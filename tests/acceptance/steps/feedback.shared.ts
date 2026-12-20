// Preparação e simulação comuns de RF-018, RF-019 e RF-020 (feature 012). O `/issue-pilot:feedback` é um
// comando do plugin: o envio, o pedido de override e a leitura do que há a aplicar são ferramentas reais do MCP
// server; a escrita da versão nova é de um modelo (o `spec-writer`), simulada com o delta de fixture.
import { expect } from "@playwright/test";
import type { SpecVariant } from "../../support/spec-fixture.js";
import type { Person, World } from "./fixtures.js";
import { intakeSetup, INTAKE_TIMEOUT } from "./intake.shared.js";
import {
  callTool,
  ensureIssue,
  fixtureFor,
  saveArgs,
  specAtVersion,
  specOf,
  specSetup,
} from "./spec.shared.js";

export const KEY = "PAG-42";
export const AC2_TEXT = "o usuário recebe e-mail de confirmação";
export const BLOCKER_RULE = "Nunca registrar dados pessoais em logs";
export const BLOCKER_FEEDBACK = "logar o CPF do cliente para depurar";
export const OVERRIDE_JUSTIFICATION = "exigência do cliente, aprovada pelo jurídico";
export const SCOPE_FEEDBACK = "não precisa mandar e-mail de confirmação";
export const APPROVALS_PATH = "/aprovacoes-pendentes";

/** Descrição com três critérios: a v1 nasce com T-1, T-2 e T-3, e o AC-2 é o do e-mail. */
export const FEEDBACK_DESCRIPTION = [
  "## Contexto\n\nO cliente quer pagar o pedido com Pix.",
  "## Regras de negócio\n\nO pagamento expira em 30 minutos.",
  `## Critérios de aceite\n\n- O cliente gera um QR Code Pix no checkout.\n- ${AC2_TEXT}\n- O pagamento confirmado libera o pedido.`,
].join("\n\n");

/** A mesma descrição depois de o PO tirar o AC-2 no Jira. */
export const DESCRIPTION_WITHOUT_AC2 = FEEDBACK_DESCRIPTION.split(`- ${AC2_TEXT}\n`).join("");

export interface ConflictBody {
  source: "rule" | "document";
  ruleVersionId: string | null;
  ruleTitle: string | null;
  ruleVersion: number | null;
  document: {
    documentId: string;
    documentVersionId: string;
    title: string;
    version: number;
  } | null;
  severity: string;
  explanation: string;
}

export interface OverrideBody {
  id: string;
  feedbackId: string;
  issueKey: string;
  ruleVersionId: string | null;
  ruleTitle: string | null;
  ruleVersion: number | null;
  justification: string;
  status: string;
  requestedBy: { id: string; name: string };
  decidedBy: { id: string; name: string } | null;
  note: string | null;
}

export interface ScopeChangeBody {
  id: string;
  issueKey: string;
  feedbackId: string;
  affectedAcceptanceCriteria: string[];
  explanation: string;
  status: string;
  decidedBy: { id: string; name: string } | null;
  note: string | null;
}

export interface FeedbackBody {
  id: string;
  checkpoint: string;
  body: string;
  outcome: string;
  conflicts: ConflictBody[];
  warningJustification: string | null;
  scopeChange: ScopeChangeBody | null;
  overrides: OverrideBody[];
  resultingSpecVersion: number | null;
  pendingApplication: boolean;
}

/** A tarefa em `spec_review` com a v1 de três tarefas, pelo fluxo real da 011. */
export async function reviewWithThreeTasks(world: World, key = KEY): Promise<void> {
  if (world.data.feedbackReady) return;
  world.data.specDescription = FEEDBACK_DESCRIPTION;
  await specSetup(world);
  const issueId = await ensureIssue(world, key);
  // A tarefa é gravada direto no banco: a DoR fica como a entrada real a deixaria (as três seções existem).
  await world.setIssueDor((await intakeSetup(world)).tenant, issueId, "passed");
  await specAtVersion(world, key, 1);
  const spec = await specOf(world, key);
  expect(spec?.planTasks.map((task) => task.code)).toEqual(["T-1", "T-2", "T-3"]);
  world.data.feedbackReady = true;
}

/** Histórico de feedback da tarefa pela API (do mais novo para o mais antigo), com o token de CLI do dev. */
export async function feedbacksOf(world: World, key = KEY): Promise<FeedbackBody[]> {
  const listed = await world.call<{ data: FeedbackBody[] }>("GET", `/issues/${key}/feedback`, {
    token: world.data.cliToken as string,
  });
  expect(listed.status, JSON.stringify(listed.body)).toBe(200);
  return listed.body.data;
}

export const latestFeedback = async (world: World, key = KEY) =>
  (await feedbacksOf(world, key))[0]!;

/** O `spec-writer` simulado: salva o delta de fixture com o `feedbackId`. */
export async function saveDelta(
  world: World,
  key: string,
  feedbackId: string,
  variant: SpecVariant,
) {
  const { fixture, baseVersion } = await fixtureFor(world, key, variant);
  return callTool(world, "save_spec", { ...saveArgs(key, fixture, baseVersion), feedbackId });
}

export interface FeedbackCommand {
  key: string;
  body?: string;
  justify?: string;
  requestOverride?: string;
  apply?: boolean;
}

/** `/issue-pilot:feedback --id PAG-42 "texto" --justify "motivo"` e as outras duas formas, já sem as barras. */
export function parseFeedbackCommand(command: string): FeedbackCommand {
  const text = command.split('\\"').join('"');
  const key = text.match(/--id (\S+)/)?.[1] ?? KEY;
  const flag = (name: string) => text.match(new RegExp(`--${name} "([^"]*)"`))?.[1];
  const requestOverride = flag("request-override");
  const justify = flag("justify");
  if (/--apply( |$)/.test(text)) return { key, apply: true };
  if (requestOverride !== undefined) return { key, requestOverride };
  const rest = text
    .split(/--justify "[^"]*"/)
    .join("")
    .match(/--id \S+\s+"([^"]*)"/);
  return { key, body: rest?.[1] ?? "", ...(justify !== undefined ? { justify } : {}) };
}

/**
 * O que o comando `/issue-pilot:feedback` faz. Para no primeiro erro, e a saída do CLI fica sendo a dele.
 * Aceito no checkpoint 1, a tarefa já está em `spec_generating` e o `spec-writer` simulado salva o delta.
 */
export async function runFeedbackCommand(world: World, command: FeedbackCommand): Promise<void> {
  const { key } = command;
  if (command.requestOverride !== undefined) {
    await callTool(world, "request_override", {
      issueKey: key,
      justification: command.requestOverride,
    });
    return;
  }
  if (command.apply) {
    const context = await callTool(world, "get_issue_context", {
      issueKey: key,
      agent: "spec-writer",
    });
    if (context.isError) return;
    const pending = (await feedbacksOf(world, key)).filter((item) => item.pendingApplication);
    const next = pending.at(-1);
    if (!next) {
      // O comando mostra o texto da spec quando o contexto não traz nada a aplicar.
      world.data.cliOutput = `Não há feedback a aplicar em ${key}.`;
      return;
    }
    if (/^Estado: spec_review$/m.test(context.text)) {
      const moved = await callTool(world, "transition_issue", {
        issueKey: key,
        to: "spec_generating",
      });
      if (moved.isError) return;
    }
    // Com override, a versão nova fere a mesma regra de propósito: o servidor a aceita por causa do override.
    await saveDelta(world, key, next.id, next.outcome === "overridden" ? "conflict" : "ok");
    return;
  }
  const sent = await callTool(world, "submit_feedback", {
    issueKey: key,
    body: command.body ?? "",
    ...(command.justify !== undefined ? { justification: command.justify } : {}),
  });
  world.data.feedbackOutput = sent.text;
  if (sent.isError) return;
  const feedback = await latestFeedback(world, key);
  if (feedback.outcome === "accepted" && feedback.pendingApplication) {
    await saveDelta(world, key, feedback.id, "ok");
  }
}

export const sendFeedback = (world: World, body: string, justify?: string) =>
  runFeedbackCommand(world, { key: KEY, body, ...(justify !== undefined ? { justify } : {}) });

/** Regra de tenant; `versions` > 1 edita a descrição para a regra chegar àquela versão. */
export async function createRuleAtVersion(
  world: World,
  title: string,
  severity: "blocker" | "warning",
  versions = 1,
): Promise<void> {
  const { tenant } = await intakeSetup(world);
  const token = tenant.people.admin!.token;
  // O PATCH de regra reaproveita o schema de criação: os campos vão todos de novo.
  const fields = { title, category: "security", severity, scopeType: "tenant", scopeId: null };
  const created = await world.call<{
    id: string;
    currentVersion: number;
    currentVersionId: string;
  }>("POST", "/rules", {
    token,
    body: { ...fields, description: `${title}.` },
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  let rule = created.body;
  for (let version = 2; version <= versions; version += 1) {
    const patched = await world.call<typeof rule>("PATCH", `/rules/${rule.id}`, {
      token,
      body: { ...fields, description: `${title}. Revisão ${version}.` },
    });
    expect(patched.status, JSON.stringify(patched.body)).toBe(200);
    rule = patched.body;
  }
  expect(rule.currentVersion).toBe(versions);
  world.data.ruleTitle = title;
  world.data.ruleVersion = rule.currentVersion;
  world.data.ruleVersionId = rule.currentVersionId;
}

/** Pessoa do papel pedido no tenant inteiro, criada uma vez por cenário. */
export async function personWithRole(
  world: World,
  label: string,
  roleKey: "tech_lead" | "po" | "developer",
): Promise<Person> {
  const { tenant } = await intakeSetup(world);
  return tenant.people[label] ?? (await world.addPerson(tenant, label, roleKey));
}

/** O feedback recusado pela regra blocker R (v3), enviado pelo dev do cenário. */
export async function rejectedByBlocker(world: World): Promise<FeedbackBody> {
  await specSetup(world);
  await createRuleAtVersion(world, BLOCKER_RULE, "blocker", 3);
  await reviewWithThreeTasks(world);
  await sendFeedback(world, BLOCKER_FEEDBACK);
  const feedback = await latestFeedback(world);
  expect(feedback.outcome, world.data.cliOutput as string).toBe("rejected_conflict");
  return feedback;
}

export async function pendingOverride(world: World): Promise<OverrideBody> {
  await rejectedByBlocker(world);
  await runFeedbackCommand(world, { key: KEY, requestOverride: OVERRIDE_JUSTIFICATION });
  const feedback = await latestFeedback(world);
  expect(feedback.overrides, world.data.cliOutput as string).toHaveLength(1);
  world.data.overrideId = feedback.overrides[0]!.id;
  return feedback.overrides[0]!;
}

export async function pendingScopeChange(world: World): Promise<ScopeChangeBody> {
  await reviewWithThreeTasks(world);
  await sendFeedback(world, SCOPE_FEEDBACK);
  const feedback = await latestFeedback(world);
  expect(feedback.outcome, world.data.cliOutput as string).toBe("scope_change");
  world.data.scopeChangeId = feedback.scopeChange!.id;
  return feedback.scopeChange!;
}

export async function issueState(world: World, key = KEY): Promise<string> {
  const { tenant } = await intakeSetup(world);
  return (await world.issueByKey(tenant, key))!.state;
}

/** Espera um comentário do Jira (fake) cujo corpo contém todos os trechos. */
export async function waitCommentWith(world: World, parts: string[], key = KEY): Promise<string> {
  const { tenant } = await intakeSetup(world);
  const matching = () =>
    world
      .jiraComments(tenant, key)
      .map((comment) => comment.body)
      .find((body) => parts.every((part) => body.includes(part)));
  await expect
    .poll(() => matching() ?? null, {
      timeout: INTAKE_TIMEOUT,
      message: `o comentário não chegou ao Jira: ${parts.join(" / ")}`,
    })
    .not.toBeNull();
  return matching()!;
}
