// Preparação e simulação comuns de RF-017 (feature 011). O `/issue-pilot:spec` é um comando do plugin cujo
// texto é escrito por um modelo; aqui o agente `spec-writer` é simulado com as ferramentas reais do MCP
// server, na ordem do comando: get_issue_context → transition_issue (só fora de `spec_generating`) →
// check_rule_conflict → save_spec.
import { expect } from "@playwright/test";
import { FAKE_GITHUB_REPOSITORIES } from "@issue-pilot/integrations";
import { CliSession } from "../../support/mcp-client.js";
import {
  buildSpecFixture,
  type FixtureDocument,
  type FixtureRule,
  type FixtureTask,
  type SpecFixture,
  type SpecVariant,
} from "../../support/spec-fixture.js";
import { cli, loggedInToken } from "./cli.steps.js";
import type { TenantFixture, World } from "./fixtures.js";
import { intakeSetup, OPT_IN_LABEL } from "./intake.shared.js";

export const SPEC_REPOSITORY = "acme/payments";

/** Descrição da tarefa no Jira (fake), com as três seções obrigatórias do template e dois critérios. */
export const SPEC_DESCRIPTION = [
  "## Contexto\n\nO cliente quer pagar o pedido com Pix.",
  "## Regras de negócio\n\nO pagamento expira em 30 minutos.",
  "## Critérios de aceite\n\n- O cliente gera um QR Code Pix no checkout.\n- O pagamento confirmado libera o pedido.",
].join("\n\n");

export interface SpecBody {
  issueKey: string;
  currentVersion: number;
  approvedVersion?: number | null;
  current: {
    version: number;
    repositoryId: string;
    contentMd: string;
    planJson: Record<string, unknown>;
    contentSha256: string;
    acceptanceCriteria: Array<{ code: string; text: string }>;
    sources: { ruleVersionIds: string[]; documentVersionIds: string[]; claudeMdCommitSha: string };
  };
  planTasks: Array<{
    code: string;
    description: string;
    coversAcceptanceCriteria: string[];
    expectedTests?: string | null;
    status: string;
    introducedInVersion: number;
    invalidatedInVersion?: number | null;
  }>;
}

/** O repositório local do dev: clone de `acme/payments` com o `CLAUDE.md` no commit. Antes da sessão de CLI. */
export function useLocalRepository(world: World, fullName = SPEC_REPOSITORY): void {
  world.data.remote ??= `git@github.com:${fullName}.git`;
  const claudeMd = FAKE_GITHUB_REPOSITORIES.find((repo) => repo.fullName === fullName)?.claudeMd;
  if (claudeMd) world.data.cliFiles ??= { "CLAUDE.md": claudeMd };
  world.data.cliCommit = true;
  // Feature 014: o `git push` da branch vai para uma cópia `--bare` local, que faz as vezes do GitHub.
  world.data.cliPushRemote ??= true;
}

export async function callTool(world: World, tool: string, args: Record<string, unknown> = {}) {
  const result = await (await cli(world)).call(tool, args);
  world.data.cliOutput = result.text;
  return result;
}

const tenantOf = (world: World): TenantFixture => world.meTenant!;

const projectOf = (world: World): string | undefined =>
  (world.data.intake as { projectId: string } | undefined)?.projectId ??
  (world.data.projectId as string | undefined);

/** A tarefa na pipeline (gravada no estado pedido, se ainda não existe) e no Jira (fake), com a descrição. */
export async function ensureIssue(world: World, key: string, state = "ready"): Promise<string> {
  const tenant = tenantOf(world);
  const existing = await world.issueByKey(tenant, key);
  const issueId =
    existing?.id ??
    (await world.seedIssue(tenant, projectOf(world)!, key, state, {
      assigneeUserId: world.me?.id,
    }));
  world.data.issueId = issueId;
  world.data.issueKey = key;
  const seeded = (world.data.jiraSeeded ??= {}) as Record<string, boolean>;
  if (!seeded[key] && tenant.jiraSpace) {
    // A tarefa foi gravada direto no banco com o próprio id como id externo: no Jira ela tem o mesmo id,
    // para o webhook de edição achar a tarefa que já está na pipeline.
    world.jiraIssue(
      tenant,
      key,
      {
        description: (world.data.specDescription as string | undefined) ?? SPEC_DESCRIPTION,
        labels: [OPT_IN_LABEL],
      },
      issueId,
    );
    seeded[key] = true;
  }
  return issueId;
}

/** Spec atual pela API, com o token de CLI do dev; nula se a tarefa não tem spec. */
export async function specOf(world: World, key: string): Promise<SpecBody | null> {
  const result = await world.call<SpecBody>("GET", `/issues/${key}/spec`, {
    token: world.data.cliToken as string,
  });
  if (result.status === 404) return null;
  expect(result.status, JSON.stringify(result.body)).toBe(200);
  return result.body;
}

export async function repositoryIdOf(world: World): Promise<string> {
  if (world.data.repositoryId) return world.data.repositoryId as string;
  const listed = await world.call<{ data: Array<{ id: string }> }>(
    "GET",
    `/projects/${projectOf(world)}/repositories`,
    { token: tenantOf(world).people.admin!.token },
  );
  expect(listed.status, JSON.stringify(listed.body)).toBe(200);
  world.data.repositoryId = listed.body.data[0]!.id;
  return world.data.repositoryId as string;
}

/** Regras ativas que valem para o repositório, como o `get_rules` as entrega ao agente. */
export async function effectiveRules(world: World): Promise<FixtureRule[]> {
  const listed = await world.call<{
    data: Array<{ currentVersionId: string; title: string; currentVersion: number }>;
  }>("GET", `/rules?effectiveForRepositoryId=${await repositoryIdOf(world)}&pageSize=100`, {
    token: world.data.cliToken as string,
  });
  expect(listed.status, JSON.stringify(listed.body)).toBe(200);
  return listed.body.data.map((rule) => ({
    versionId: rule.currentVersionId,
    title: rule.title,
    version: rule.currentVersion,
  }));
}

export async function fixtureFor(
  world: World,
  key: string,
  variant: SpecVariant = "ok",
): Promise<{ fixture: SpecFixture; baseVersion: number }> {
  const current = await specOf(world, key);
  const baseVersion = current?.currentVersion ?? 0;
  const previousTasks: FixtureTask[] = (current?.planTasks ?? []).map((task) => ({
    code: task.code,
    status: task.status,
  }));
  const fixture = buildSpecFixture({
    issueKey: key,
    description: (world.data.specDescription as string | undefined) ?? SPEC_DESCRIPTION,
    rules: await effectiveRules(world),
    documents: (world.data.specDocuments as FixtureDocument[] | undefined) ?? [],
    previousTasks,
    baseVersion,
    variant,
  });
  return { fixture, baseVersion };
}

export const saveArgs = (key: string, fixture: SpecFixture, baseVersion: number) => ({
  issueKey: key,
  baseVersion,
  contentMd: fixture.contentMd,
  acceptanceCriteria: fixture.acceptanceCriteria,
  planTasks: fixture.planTasks,
  ruleVersionIds: fixture.ruleVersionIds,
  documentVersionIds: fixture.documentVersionIds,
  agent: "spec-writer",
});

/** `save_spec` com a spec de fixture da variante (a tarefa já está em `spec_generating`). */
export async function saveFixture(world: World, key: string, variant: SpecVariant = "ok") {
  const { fixture, baseVersion } = await fixtureFor(world, key, variant);
  return callTool(world, "save_spec", saveArgs(key, fixture, baseVersion));
}

/**
 * O que o comando `/issue-pilot:spec --id <key>` faz, com o `spec-writer` simulado. Para no primeiro erro, e a
 * saída do CLI fica sendo a dele.
 */
export async function runSpecCommand(
  world: World,
  key: string,
  options: { variant?: SpecVariant } = {},
): Promise<void> {
  if (!world.data.cliToken) await loggedInToken(world);
  // Sem projeto no cenário (ex. o Auditor de RF-011), não há tarefa a preparar: o comando para na
  // verificação comum da primeira ferramenta.
  if (projectOf(world)) await ensureIssue(world, key);
  const context = await callTool(world, "get_issue_context", {
    issueKey: key,
    agent: "spec-writer",
  });
  world.data.contextOutput = context.text;
  if (context.isError) return;
  // Em `spec_generating`, uma geração anterior não terminou: o comando a retoma sem transição.
  if (!/^Estado: spec_generating$/m.test(context.text)) {
    const moved = await callTool(world, "transition_issue", {
      issueKey: key,
      to: "spec_generating",
    });
    if (moved.isError) return;
  }
  const { fixture, baseVersion } = await fixtureFor(world, key, options.variant);
  // O `spec-writer` confere antes de salvar, com os critérios e o plano; a simulação segue para o
  // `save_spec` de qualquer forma, para o cenário ver o que o servidor decide.
  const checked = await callTool(world, "check_rule_conflict", {
    issueKey: key,
    subject: "spec",
    text: fixture.contentMd,
    acceptanceCriteria: fixture.acceptanceCriteria,
    planTasks: fixture.planTasks,
    agent: "spec-writer",
  });
  world.data.conflictOutput = checked.text;
  // Feature 012: com um feedback liberado no contexto (mudança de escopo aprovada), a versão o aplica.
  const feedbackId = world.data.specFeedbackId as string | undefined;
  await callTool(world, "save_spec", {
    ...saveArgs(key, fixture, baseVersion),
    ...(feedbackId ? { feedbackId } : {}),
  });
}

/** Leva a tarefa até `spec_review` com a versão pedida, pelo fluxo real (uma geração por versão). */
export async function specAtVersion(world: World, key: string, version: number): Promise<void> {
  useLocalRepository(world);
  for (let current = (await currentVersion(world, key)) + 1; current <= version; current += 1) {
    await runSpecCommand(world, key);
    const spec = await specOf(world, key);
    expect(spec?.currentVersion, world.data.cliOutput as string).toBe(current);
  }
}

async function currentVersion(world: World, key: string): Promise<number> {
  if (!world.data.cliToken) return 0;
  return (await specOf(world, key))?.currentVersion ?? 0;
}

/** Outra sessão do mesmo dev (outro clone do repositório) gera e salva a versão seguinte. */
export async function saveFromAnotherSession(world: World, key: string): Promise<void> {
  const other = await CliSession.start({
    remote: world.data.remote as string,
    token: world.data.cliToken as string,
    files: world.data.cliFiles as Record<string, string>,
    commit: true,
  });
  world.cleanup.push(() => other.close());
  const moved = await other.call("transition_issue", { issueKey: key, to: "spec_generating" });
  expect(moved.isError, moved.text).toBe(false);
  const { fixture, baseVersion } = await fixtureFor(world, key);
  const saved = await other.call("save_spec", saveArgs(key, fixture, baseVersion));
  expect(saved.isError, saved.text).toBe(false);
}

/** Preparação dos cenários de RF-017: projeto mapeado, repositório local e dev logada. */
export async function specSetup(world: World) {
  const setup = await intakeSetup(world);
  useLocalRepository(world);
  if (!world.data.cliToken) await loggedInToken(world);
  return setup;
}
