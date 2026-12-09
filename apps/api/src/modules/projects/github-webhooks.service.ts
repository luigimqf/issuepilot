// Recebimento mínimo do webhook do GitHub (feature 003; a 009 estende com PR, instalação e fila). O tenant vem
// da instalação (`integration_by_github_installation`). Só `push` ao branch padrão de um repositório vinculado é
// processado: revalida o CLAUDE.md no commit `after`, antes da resposta. Idempotente por `X-GitHub-Delivery`; a
// reentrega de uma entrega que falhou (ou ficou presa em `received`) processa de novo.
// O payload é dado, nunca instrução; só os campos abaixo são lidos.
import { Inject, Injectable, Logger } from "@nestjs/common";
import { repositoriesRepo, webhookDeliveriesRepo, type DbClient } from "@issue-pilot/db";
import { isIntegrationError, type IntegrationProviders } from "@issue-pilot/integrations";
import { uuidv7 } from "uuidv7";
import { z } from "zod";
import { describeForLog } from "../../common/errors/error.filter.js";
import type { ClaudeMdConsistencyQueue } from "../../infra/queues.js";
import {
  CLAUDE_MD_CONSISTENCY_QUEUE,
  DB_CLIENT,
  INTEGRATION_PROVIDERS,
} from "../../infra/tokens.js";
import { ClaudeMdCheckService } from "./claude-md-check.service.js";

const pushSchema = z.object({
  ref: z.string(),
  after: z.string().regex(/^[0-9a-f]{40}$/),
  repository: z.object({
    id: z.union([z.number(), z.string()]).transform(String),
    full_name: z.string().min(3),
    default_branch: z.string().min(1),
  }),
  installation: z.object({ id: z.union([z.number(), z.string()]).transform(String) }),
});

const DELETED_BRANCH = /^0{40}$/;

/** Entrega em `received` há mais tempo que isto foi interrompida e pode ser retomada pela reentrega. */
const STUCK_DELIVERY_MS = 5 * 60_000;

export type GithubWebhookOutcome = "processed" | "failed" | "ignored";

@Injectable()
export class GithubWebhooksService {
  private readonly logger = new Logger(GithubWebhooksService.name);

  constructor(
    @Inject(DB_CLIENT) private readonly db: DbClient,
    @Inject(INTEGRATION_PROVIDERS) private readonly providers: IntegrationProviders,
    @Inject(CLAUDE_MD_CONSISTENCY_QUEUE) private readonly claudeMdQueue: ClaudeMdConsistencyQueue,
    private readonly claudeMd: ClaudeMdCheckService,
  ) {}

  /** Entrega já verificada (assinatura e id). `ignored` = nada gravado (responde 200). */
  async handle(delivery: {
    deliveryId: string;
    eventType: string;
    payload: unknown;
  }): Promise<GithubWebhookOutcome> {
    if (delivery.eventType !== "push") return "ignored";
    const parsed = pushSchema.safeParse(delivery.payload);
    if (!parsed.success || DELETED_BRANCH.test(parsed.data.after)) return "ignored";
    const push = parsed.data;

    const owner = await this.db.findGithubInstallation(push.installation.id);
    if (!owner) return "ignored";
    const { tenantId } = owner;

    // Repositório vinculado + branch padrão do payload (o atual no GitHub) + entrega nova, numa transação.
    const accepted = await this.db.withTenant(tenantId, async (tx) => {
      const repo = await repositoriesRepo.findByExternalId(tx, "github", push.repository.id);
      if (!repo || push.ref !== `refs/heads/${push.repository.default_branch}`) return null;
      const id =
        (await webhookDeliveriesRepo.insertDelivery(tx, {
          id: uuidv7(),
          tenantId,
          provider: "github",
          deliveryId: delivery.deliveryId,
          eventType: "push",
        })) ??
        // Reentrega de uma entrega que falhou ou ficou presa (processo interrompido): processa de novo.
        (await webhookDeliveriesRepo.claimDeliveryForRetry(
          tx,
          "github",
          delivery.deliveryId,
          new Date(Date.now() - STUCK_DELIVERY_MS),
        ));
      return id ? { deliveryRowId: id, repositoryId: repo.id } : null;
    });
    if (!accepted) return "ignored";

    const fullName = push.repository.full_name;
    const defaultBranch = push.repository.default_branch;
    try {
      // Chamada ao GitHub fora da transação, no commit do push.
      const git = this.providers.git.create({ installationId: push.installation.id });
      const reading = await this.claudeMd.read(git, { fullName, defaultBranch }, push.after);
      const saved = await this.db.withTenant(tenantId, async (tx) => {
        const current = await repositoriesRepo.findRepository(tx, accepted.repositoryId);
        const row = current
          ? await this.claudeMd.save(
              tx,
              current,
              reading,
              { type: "webhook", id: "github" },
              { defaultBranch, fullName },
            )
          : null;
        await webhookDeliveriesRepo.finishDelivery(tx, accepted.deliveryRowId, {
          status: "processed",
        });
        return row;
      });
      // Depois do commit: o CLAUDE.md novo é comparado com as regras no worker (feature 008). Falha ao
      // enfileirar só loga (a fila nunca rejeita): a entrega já está processada.
      if (saved && this.claudeMd.needsConsistencyCheck(saved)) {
        await this.claudeMdQueue.enqueue({ tenantId, repositoryId: saved.id });
      }
      return "processed";
    } catch (error) {
      const code = isIntegrationError(error) ? error.code : "internal";
      if (code === "internal") {
        this.logger.error(`Push do GitHub não processado: ${describeForLog(error)}`);
      }
      await this.db.withTenant(tenantId, (tx) =>
        webhookDeliveriesRepo.finishDelivery(tx, accepted.deliveryRowId, {
          status: "failed",
          error: code,
        }),
      );
      return "failed";
    }
  }
}
