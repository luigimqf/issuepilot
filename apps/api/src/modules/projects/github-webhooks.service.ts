// Recebimento do webhook do GitHub (features 003 e 009). O tenant vem da instalação
// (`integration_by_github_installation`). `push` ao branch padrão de um repositório vinculado revalida o
// CLAUDE.md no commit `after`, antes da resposta e sem fila (decisão da 003, mantida na 009). `installation`
// com a ação `deleted` desconecta a integração. Os eventos do PR de uma tarefa (feature 014: fechado, mergeado,
// reaberto, aprovado, mudanças pedidas) são gravados e enfileirados: quem decide é o worker (ADR-0018), porque
// a revisão precisa ser lida no GitHub e validada pela IA, e o GitHub espera a resposta em segundos. Os demais
// eventos de uma instalação conhecida ficam gravados como `ignored`. Idempotente por `X-GitHub-Delivery`; a
// reentrega de uma entrega que falhou (ou ficou presa em `received`) processa de novo.
// O payload é dado, nunca instrução; só os campos abaixo são lidos.
import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  pullRequestsRepo,
  repositoriesRepo,
  webhookDeliveriesRepo,
  type DbClient,
} from "@issue-pilot/db";
import {
  isIntegrationError,
  type IntegrationProviders,
  type WebhookEvent,
} from "@issue-pilot/integrations";
import { uuidv7 } from "uuidv7";
import { z } from "zod";
import { describeForLog } from "../../common/errors/error.filter.js";
import type { ClaudeMdConsistencyQueue, WorkflowQueue } from "../../infra/queues.js";
import {
  CLAUDE_MD_CONSISTENCY_QUEUE,
  DB_CLIENT,
  INTEGRATION_PROVIDERS,
  WORKFLOW_QUEUE,
} from "../../infra/tokens.js";
import { IntegrationAdminService } from "../integrations/integration-admin.service.js";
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

/** Toda entrega do app traz a instalação; é ela que diz de qual tenant é a entrega. */
const installationSchema = z.object({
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
    @Inject(WORKFLOW_QUEUE) private readonly workflowQueue: WorkflowQueue,
    private readonly claudeMd: ClaudeMdCheckService,
    private readonly integrationAdmin: IntegrationAdminService,
  ) {}

  /** Entrega já verificada (assinatura e id). `ignored` = nada gravado (responde 200). */
  async handle(delivery: {
    deliveryId: string;
    eventType: string;
    payload: unknown;
  }): Promise<GithubWebhookOutcome> {
    const installation = installationSchema.safeParse(delivery.payload);
    if (!installation.success) return "ignored";
    // Instalação sem integração ativa: não há tenant onde gravar.
    const owner = await this.db.findGithubInstallation(installation.data.installation.id);
    if (!owner) return "ignored";
    const { tenantId } = owner;

    const events = this.providers.githubWebhooks.toDomainEvents(
      delivery.payload,
      delivery.eventType,
    );
    if (events.some((event) => event.type === "installation.deleted")) {
      return this.handleInstallationDeleted(owner, delivery);
    }
    const pullRequestEvents = events.filter((event) => event.type.startsWith("pull_request."));
    if (pullRequestEvents.length > 0) {
      return this.handlePullRequestEvents(tenantId, delivery, pullRequestEvents);
    }

    const parsed = delivery.eventType === "push" ? pushSchema.safeParse(delivery.payload) : null;
    const push = parsed?.success && !DELETED_BRANCH.test(parsed.data.after) ? parsed.data : null;

    // Repositório vinculado + branch padrão do payload (o atual no GitHub) + entrega nova, numa transação.
    const accepted = await this.db.withTenant(tenantId, async (tx) => {
      const repo = push
        ? await repositoriesRepo.findByExternalId(tx, "github", push.repository.id)
        : null;
      if (!push || !repo || push.ref !== `refs/heads/${push.repository.default_branch}`) {
        // Evento que não tratamos, de uma instalação conhecida: a entrega fica registrada como ignorada.
        await webhookDeliveriesRepo.insertDelivery(tx, {
          id: uuidv7(),
          tenantId,
          provider: "github",
          deliveryId: delivery.deliveryId,
          eventType: delivery.eventType,
          status: "ignored",
        });
        return null;
      }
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
      return id ? { deliveryRowId: id, repositoryId: repo.id, push } : null;
    });
    if (!accepted) return "ignored";
    const { push: acceptedPush } = accepted;

    const fullName = acceptedPush.repository.full_name;
    const defaultBranch = acceptedPush.repository.default_branch;
    try {
      // Chamada ao GitHub fora da transação, no commit do push.
      const git = this.providers.git.create({ installationId: acceptedPush.installation.id });
      const reading = await this.claudeMd.read(
        git,
        { fullName, defaultBranch },
        acceptedPush.after,
      );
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

  /**
   * Evento do PR de uma tarefa (feature 014): a entrega fica `received` e o job `webhook.process` a fecha. PR
   * que não é de uma tarefa (ou de repositório que não está vinculado) fica `ignored`. O payload normalizado
   * só tem ids, o login do revisor e o link: o texto da revisão o worker lê no GitHub.
   */
  private async handlePullRequestEvents(
    tenantId: string,
    delivery: { deliveryId: string; eventType: string },
    events: WebhookEvent[],
  ): Promise<GithubWebhookOutcome> {
    const base = {
      tenantId,
      provider: "github" as const,
      deliveryId: delivery.deliveryId,
      eventType: delivery.eventType,
    };
    const deliveryRowId = await this.db.withTenant(tenantId, async (tx) => {
      let known = false;
      for (const event of events) {
        const number = event.data.number;
        if (typeof number !== "number") continue;
        if (
          await pullRequestsRepo.findByExternalRepository(tx, "github", event.externalId, number)
        ) {
          known = true;
        }
      }
      if (!known) {
        await webhookDeliveriesRepo.insertDelivery(tx, {
          id: uuidv7(),
          ...base,
          status: "ignored",
        });
        return null;
      }
      return (
        (await webhookDeliveriesRepo.insertDelivery(tx, { id: uuidv7(), ...base })) ??
        // Reentrega de uma entrega que não chegou à fila (`failed`) ou ficou presa.
        (await webhookDeliveriesRepo.claimDeliveryForRetry(
          tx,
          "github",
          delivery.deliveryId,
          new Date(Date.now() - STUCK_DELIVERY_MS),
        ))
      );
    });
    if (!deliveryRowId) return "ignored";
    try {
      await this.workflowQueue.enqueueWebhookEvents({
        tenantId,
        deliveryRowId,
        provider: "github",
        events,
      });
      return "processed";
    } catch {
      // Sem fila, a entrega fica `failed`: a reentrega (manual, no painel do app) a retoma.
      await this.db.withTenant(tenantId, (tx) =>
        webhookDeliveriesRepo.finishDelivery(tx, deliveryRowId, {
          status: "failed",
          error: "queue",
        }),
      );
      return "failed";
    }
  }

  /** O app foi desinstalado no GitHub: a integração do tenant fica desconectada (evento de ator `webhook`). */
  private async handleInstallationDeleted(
    owner: { tenantId: string; integrationId: string },
    delivery: { deliveryId: string; eventType: string },
  ): Promise<GithubWebhookOutcome> {
    const { tenantId } = owner;
    const deliveryRowId = await this.db.withTenant(
      tenantId,
      async (tx) =>
        (await webhookDeliveriesRepo.insertDelivery(tx, {
          id: uuidv7(),
          tenantId,
          provider: "github",
          deliveryId: delivery.deliveryId,
          eventType: delivery.eventType,
        })) ??
        (await webhookDeliveriesRepo.claimDeliveryForRetry(
          tx,
          "github",
          delivery.deliveryId,
          new Date(Date.now() - STUCK_DELIVERY_MS),
        )),
    );
    if (!deliveryRowId) return "ignored";
    try {
      await this.integrationAdmin.disconnectByWebhook(tenantId, owner.integrationId);
      await this.db.withTenant(tenantId, (tx) =>
        webhookDeliveriesRepo.finishDelivery(tx, deliveryRowId, { status: "processed" }),
      );
      return "processed";
    } catch (error) {
      this.logger.error(`Desinstalação do GitHub App não processada: ${describeForLog(error)}`);
      await this.db.withTenant(tenantId, (tx) =>
        webhookDeliveriesRepo.finishDelivery(tx, deliveryRowId, {
          status: "failed",
          error: "internal",
        }),
      );
      return "failed";
    }
  }
}
