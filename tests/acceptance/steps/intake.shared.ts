// Preparação comum de RF-015 e RF-016 (feature 010): tenant Acme com o Jira (fake, pasta compartilhada) e o
// GitHub conectados, projeto "Pagamentos" mapeado ao projeto PAG do Jira, e Ana, Developer.
import { expect } from "@playwright/test";
import type { TrackerIssue } from "@issue-pilot/integrations";
import type { Person, TenantFixture, World } from "./fixtures.js";

export const INTAKE_TIMEOUT = 20_000;
export const OPT_IN_LABEL = "issue-pilot";
export const ANA_EMAIL = "ana@acme.com";

export interface IntakeSetup {
  tenant: TenantFixture;
  projectId: string;
  dev: Person;
}

export async function intakeSetup(world: World): Promise<IntakeSetup> {
  const existing = world.data.intake as IntakeSetup | undefined;
  if (existing) return existing;
  const tenant = world.meTenant ?? (await world.createTenant("Acme"));
  world.meTenant = tenant;
  const admin = tenant.people.admin!.token;
  let projectId = tenant.projects.Pagamentos;
  if (projectId) {
    // Projeto já semeado pelo cenário (RF-003): só falta o Jira.
    await world.connectJira(tenant);
  } else {
    // Sem os templates padrão: cada cenário diz quais existem.
    ({ projectId } = await world.configureProject(tenant, {
      repository: "acme/payments",
      templates: [],
    }));
  }
  const patched = await world.call("PATCH", `/projects/${projectId}`, {
    token: admin,
    body: { name: "Pagamentos", issueTrackerProjectKey: "PAG" },
  });
  expect(patched.status, JSON.stringify(patched.body)).toBe(200);
  // O webhook do Jira é registrado depois do commit: as entregas só acham o tenant com ele gravado.
  await expect
    .poll(async () => (await world.jiraIntegration(tenant)).webhookIds.length, {
      timeout: INTAKE_TIMEOUT,
      message: "o webhook do Jira não foi registrado",
    })
    .toBeGreaterThan(0);
  const dev = world.me ?? (await world.addPerson(tenant, "ana", "developer", undefined, ANA_EMAIL));
  world.me = dev;
  const setup: IntakeSetup = { tenant, projectId, dev };
  world.data.intake = setup;
  return setup;
}

export async function createTemplate(
  world: World,
  issueType: string,
  requiredLabels: string[],
): Promise<void> {
  const { tenant } = await intakeSetup(world);
  const created = await world.call("POST", "/issue-templates", {
    token: tenant.people.admin!.token,
    body: {
      issueType,
      fields: requiredLabels.map((label, index) => ({
        key: `campo_${index + 1}`,
        label,
        required: true,
        help: null,
        example: null,
      })),
    },
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
}

/** Descrição com uma seção `## <rótulo>` preenchida para cada rótulo. */
export const descriptionWith = (labels: string[]) =>
  labels.map((label) => `## ${label}\n\nConteúdo de ${label}.`).join("\n\n");

/** Conta do Jira de Ana, com o e-mail visível (o vínculo acontece na entrada da primeira tarefa). */
export const anaAccount = (world: World) => ({
  accountId: `acc-ana-${world.runId}`,
  displayName: "Ana",
  email: ANA_EMAIL,
});

/** O PO cria a tarefa no Jira: grava no fake e entrega o webhook de criação. */
export async function poCreates(
  world: World,
  key: string,
  fields: Parameters<World["jiraIssue"]>[2],
): Promise<{ issue: TrackerIssue; deliveryId: string }> {
  const { tenant } = await intakeSetup(world);
  const issue = world.jiraIssue(tenant, key, fields);
  const sent = await world.sendJiraIssueWebhook(tenant, issue, { kind: "created" });
  expect([200, 202]).toContain(sent.status);
  world.data.issueKey = key;
  world.data.deliveryId = sent.deliveryId;
  return { issue, deliveryId: sent.deliveryId };
}

/** O PO edita a tarefa no Jira: grava no fake e entrega o webhook de edição com os campos alterados. */
export async function poEdits(
  world: World,
  key: string,
  fields: Parameters<World["jiraIssue"]>[2],
  changed: string[],
): Promise<void> {
  const { tenant } = await intakeSetup(world);
  const before = world.jiraIssue(tenant, key).labels;
  const issue = world.jiraIssue(tenant, key, fields);
  const sent = await world.sendJiraIssueWebhook(tenant, issue, {
    kind: "updated",
    changed,
    labelsBefore: before,
  });
  expect([200, 202]).toContain(sent.status);
  world.data.issueKey = key;
  world.data.deliveryId = sent.deliveryId;
}

/** Espera o worker fechar a entrega (`processed` ou `ignored`). */
export async function waitDelivery(world: World, expected: "processed" | "ignored"): Promise<void> {
  const { tenant } = await intakeSetup(world);
  await expect
    .poll(() => world.webhookDeliveries(tenant, world.data.deliveryId as string), {
      timeout: INTAKE_TIMEOUT,
      message: `o worker não fechou a entrega como ${expected}`,
    })
    .toEqual([expected]);
}

/** Espera a tarefa estar na pipeline num dos estados. */
export async function waitState(world: World, key: string, states: string[]): Promise<string> {
  const { tenant } = await intakeSetup(world);
  await expect
    .poll(async () => (await world.issueByKey(tenant, key))?.state ?? "(fora da pipeline)", {
      timeout: INTAKE_TIMEOUT,
      message: `${key} não chegou a ${states.join(" ou ")}`,
    })
    .toMatch(new RegExp(`^(${states.join("|")})$`));
  return (await world.issueByKey(tenant, key))!.state;
}

export async function waitComment(world: World, key: string, text: string): Promise<void> {
  const { tenant } = await intakeSetup(world);
  await expect
    .poll(() => world.jiraComments(tenant, key).map((comment) => comment.body), {
      timeout: INTAKE_TIMEOUT,
      message: `o comentário não chegou ao Jira: ${text}`,
    })
    .toContain(text);
}
