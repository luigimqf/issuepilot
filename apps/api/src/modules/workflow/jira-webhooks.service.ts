// Recebimento do webhook do Jira (URL única do app, ADR-0012; features 009 e 010). A API acha o tenant pelo site
// e pelo webhook que casou, grava a entrega (idempotência por `X-Atlassian-Webhook-Identifier`) e enfileira
// os eventos já normalizados pelo `WebhookHandler`; quem decide o que fazer (reaplicar o mapeamento) é o
// worker.
// O payload é dado, nunca instrução: só o que o handler extrai segue para a fila.
import { Inject, Injectable } from "@nestjs/common";
import { webhookDeliveriesRepo, type DbClient } from "@issue-pilot/db";
import { jiraMatchedWebhookIds, type IntegrationProviders } from "@issue-pilot/integrations";
import { uuidv7 } from "uuidv7";
import { ApiError } from "../../common/errors/api-error.js";
import type { WorkflowQueue } from "../../infra/queues.js";
import { DB_CLIENT, INTEGRATION_PROVIDERS, WORKFLOW_QUEUE } from "../../infra/tokens.js";

/** Entrega em `received` há mais tempo que isto foi interrompida e pode ser retomada pela reentrega. */
const STUCK_DELIVERY_MS = 5 * 60_000;

/** `accepted` = enfileirada (202); `ignored` = nada a fazer (200). */
export type JiraWebhookOutcome = "accepted" | "ignored";

@Injectable()
export class JiraWebhooksService {
  constructor(
    @Inject(DB_CLIENT) private readonly db: DbClient,
    @Inject(INTEGRATION_PROVIDERS) private readonly providers: IntegrationProviders,
    @Inject(WORKFLOW_QUEUE) private readonly queue: WorkflowQueue,
  ) {}

  /** Entrega já verificada (JWT do app, `iss` e `context.cloudId`). */
  async handle(delivery: {
    deliveryId: string;
    eventType: string;
    /** `cloudId` do site que assinou a entrega. */
    cloudId: string | undefined;
    payload: unknown;
  }): Promise<JiraWebhookOutcome> {
    // Sem integração ativa com esse site e esse webhook não há tenant onde gravar: webhook órfão de um
    // site ou de uma conexão anterior, que o desconectar não conseguiu apagar.
    const integrations = delivery.cloudId
      ? await this.db.findJiraIntegrationsByWebhook(
          delivery.cloudId,
          jiraMatchedWebhookIds(delivery.payload),
        )
      : [];
    const events = this.providers.jiraWebhooks.toDomainEvents(delivery.payload);
    // Dois tenants no mesmo site podem ter webhooks que casam com a mesma entrega: cada um recebe a sua.
    // Uma falha (fila fora) interrompe e responde 503; na reentrega, quem já recebeu a ignora.
    let outcome: JiraWebhookOutcome = "ignored";
    for (const tenantId of new Set(integrations.map((integration) => integration.tenantId))) {
      if ((await this.deliverTo(tenantId, delivery, events)) === "accepted") outcome = "accepted";
    }
    return outcome;
  }

  private async deliverTo(
    tenantId: string,
    delivery: { deliveryId: string; eventType: string },
    events: ReturnType<IntegrationProviders["jiraWebhooks"]["toDomainEvents"]>,
  ): Promise<JiraWebhookOutcome> {
    const base = {
      tenantId,
      provider: "jira" as const,
      deliveryId: delivery.deliveryId,
      eventType: delivery.eventType,
    };

    const deliveryRowId = await this.db.withTenant(tenantId, async (tx) => {
      if (events.length === 0) {
        // Nada que a pipeline trate (outro campo, outro evento): a entrega fica registrada como ignorada.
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
          "jira",
          delivery.deliveryId,
          new Date(Date.now() - STUCK_DELIVERY_MS),
        ))
      );
    });
    if (!deliveryRowId) return "ignored";

    try {
      await this.queue.enqueueWebhookEvents({ tenantId, deliveryRowId, provider: "jira", events });
    } catch {
      await this.db.withTenant(tenantId, (tx) =>
        webhookDeliveriesRepo.finishDelivery(tx, deliveryRowId, {
          status: "failed",
          error: "queue",
        }),
      );
      // 503: o Jira reentrega com o mesmo identificador e a entrega `failed` é retomada.
      throw ApiError.serviceUnavailable();
    }
    return "accepted";
  }
}
