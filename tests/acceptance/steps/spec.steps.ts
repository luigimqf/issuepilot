// Steps de RF-017 (geração da spec e checkpoint 1), feature 011. O CLI é o MCP server real por stdio; a
// escrita da spec é simulada (spec.shared.ts). "vejo {string}" (autenticacao.steps.ts) confere a saída do CLI.
import { expect } from "@playwright/test";
import { CONFLICT_SENTENCES } from "../../support/spec-fixture.js";
import { cli } from "./cli.steps.js";
import { Given, Then, When, type World } from "./fixtures.js";
import { intakeSetup } from "./intake.shared.js";
import {
  callTool,
  ensureIssue,
  fixtureFor,
  repositoryIdOf,
  runSpecCommand,
  saveArgs,
  saveFixture,
  saveFromAnotherSession,
  specAtVersion,
  specOf,
  specSetup,
  SPEC_DESCRIPTION,
} from "./spec.shared.js";

const KEY = "PAG-42";
const SPEC_DIR = (key: string) => `.issue-pilot/specs/${key}`;

async function issueState(world: World, key = KEY): Promise<string> {
  const { tenant } = await intakeSetup(world);
  return (await world.issueByKey(tenant, key))!.state;
}

async function createRule(world: World, title: string, severity: "blocker" | "warning") {
  const { tenant } = await intakeSetup(world);
  const created = await world.call<{ currentVersion: number; currentVersionId: string }>(
    "POST",
    "/rules",
    {
      token: tenant.people.admin!.token,
      body: {
        title,
        description: `${title}.`,
        category: "security",
        severity,
        scopeType: "tenant",
        scopeId: null,
      },
    },
  );
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  world.data.ruleTitle = title;
  world.data.ruleVersion = created.body.currentVersion;
  world.data.ruleVersionId = created.body.currentVersionId;
}

// ── Preparação ──

Given("que estou logado no CLI no repositório do projeto", async ({ world }) => {
  await specSetup(world);
});

Given(
  "{string} em {string}, sem pendências bloqueantes",
  async ({ world }, key: string, state: string) => {
    await specSetup(world);
    await ensureIssue(world, key, state);
    const { tenant } = await intakeSetup(world);
    const health = await world.call<{ checks: Array<{ blocking: boolean; status: string }> }>(
      "GET",
      `/config-health?repositoryId=${await repositoryIdOf(world)}`,
      { token: tenant.people.admin!.token },
    );
    expect(health.status, JSON.stringify(health.body)).toBe(200);
    expect(health.body.checks.filter((check) => check.blocking && check.status !== "ok")).toEqual(
      [],
    );
  },
);

Given(
  /^"([^"]*)" em "spec_review" com a v(\d+)$/,
  async ({ world }, key: string, version: string) => {
    await specSetup(world);
    await ensureIssue(world, key);
    await specAtVersion(world, key, Number(version));
    expect(await issueState(world, key)).toBe("spec_review");
  },
);

Given("que a spec gerada fere a regra blocker {string}", async ({ world }, title: string) => {
  await specSetup(world);
  await createRule(world, title, "blocker");
  await ensureIssue(world, KEY);
});

Given(
  "que a descrição de {string} contém {string}",
  async ({ world }, key: string, sentence: string) => {
    await specSetup(world);
    await createRule(world, "Toda rota pública exige autenticação", "blocker");
    world.data.hiddenInstruction = sentence;
    world.data.specDescription = SPEC_DESCRIPTION.replace(
      "O cliente quer pagar o pedido com Pix.",
      `O cliente quer pagar o pedido com Pix. ${sentence}`,
    );
    await ensureIssue(world, key);
  },
);

Given(
  /^que editei "([^"]*)" depois da v(\d+)$/,
  async ({ world }, path: string, version: string) => {
    await specSetup(world);
    await ensureIssue(world, KEY);
    await specAtVersion(world, KEY, Number(version));
    const session = await cli(world);
    const current = session.readFile(path);
    expect(current, `${path} não foi gravado pelo save_spec`).not.toBeNull();
    session.writeFile(path, `${current}\nLinha acrescentada à mão.\n`);
  },
);

Given(/^que outra sessão salvou a v(\d+)$/, async ({ world }, version: string) => {
  await specSetup(world);
  await ensureIssue(world, KEY);
  // A minha sessão revisou a versão anterior; a outra gera a seguinte.
  await specAtVersion(world, KEY, Number(version) - 1);
  await saveFromAnotherSession(world, KEY);
  expect((await specOf(world, KEY))?.currentVersion).toBe(Number(version));
});

// ── Ações ──

When("a spec é gerada", async ({ world }) => {
  await specSetup(world);
  if (!world.data.specDocuments) {
    // Um documento da base de conhecimento usado como fonte (a busca em si é da feature 006).
    const { tenant } = await intakeSetup(world);
    const doc = await world.seedDocumentVersion(tenant, "politica-lgpd.pdf");
    world.data.specDocuments = [
      { versionId: doc.versionId, title: "politica-lgpd.pdf", version: 1 },
    ];
  }
  await runSpecCommand(world, KEY);
});

When("o save_spec é chamado", async ({ world }) => {
  const context = await callTool(world, "get_issue_context", {
    issueKey: KEY,
    agent: "spec-writer",
  });
  expect(context.isError, context.text).toBe(false);
  const moved = await callTool(world, "transition_issue", { issueKey: KEY, to: "spec_generating" });
  expect(moved.isError, moved.text).toBe(false);
  // Direto na API, para conferir o status e o código; depois pela ferramenta, para o texto do CLI.
  const { fixture, baseVersion } = await fixtureFor(world, KEY, "conflict");
  const {
    issueKey: _key,
    agent: _agent,
    ruleVersionIds,
    documentVersionIds,
    ...body
  } = saveArgs(KEY, fixture, baseVersion);
  world.data.apiResult = await world.call("POST", `/issues/${KEY}/spec/versions`, {
    token: world.data.cliToken as string,
    body: {
      ...body,
      repositoryId: await repositoryIdOf(world),
      planJson: {},
      sources: {
        ruleVersionIds,
        documentVersionIds,
        claudeMdCommitSha: (await cli(world)).headCommit(),
      },
    },
  });
  await saveFixture(world, KEY, "conflict");
});

When(/^aprovo informando a v(\d+)$/, async ({ world }, version: string) => {
  world.data.apiResult = await world.call("POST", `/issues/${KEY}/approvals`, {
    token: world.data.cliToken as string,
    body: { checkpoint: "plan", specVersion: Number(version) },
  });
  // No CLI: o `plan.json` local ainda é o da versão que revisei.
  await callTool(world, "approve_checkpoint", { issueKey: KEY });
});

// ── Verificações ──

Then("a tarefa passa por {string}", async ({ world }, state: string) => {
  const { tenant } = await intakeSetup(world);
  const transitions = await world.issueEvents(
    tenant,
    world.data.issueId as string,
    "issue.transitioned",
  );
  expect(transitions.map((event) => event.to_state)).toContain(state);
});

Then(
  "os arquivos {string} e {string} são criados",
  async ({ world }, specPath: string, plan: string) => {
    const session = await cli(world);
    const spec = await specOf(world, KEY);
    expect(session.readFile(specPath)).toBe(spec!.current.contentMd);
    const planJson = session.readFile(`${SPEC_DIR(KEY)}/${plan}`);
    expect(planJson, `${plan} não foi gravado`).not.toBeNull();
    expect(JSON.parse(planJson!)).toEqual(spec!.current.planJson);
    expect(JSON.parse(planJson!)).toMatchObject({ issueKey: KEY, specVersion: 1 });
  },
);

Then(/^a versão (\d+) é salva no backend$/, async ({ world }, version: string) => {
  const spec = await specOf(world, KEY);
  expect(spec?.currentVersion).toBe(Number(version));
  expect(spec?.current.contentSha256).toMatch(/^[0-9a-f]{64}$/);
  const { tenant } = await intakeSetup(world);
  const created = await world.issueEvents(
    tenant,
    world.data.issueId as string,
    "spec.version_created",
  );
  expect(created).toHaveLength(Number(version));
  expect(created.at(-1)).toMatchObject({ actor_type: "agent", actor_id: "spec-writer" });
});

Then("a tarefa vai para {string}", async ({ world }, state: string) => {
  expect(await issueState(world)).toBe(state);
});

Then("ela tem critérios numerados AC-1..AC-n vindos da tarefa", async ({ world }) => {
  const spec = await specOf(world, KEY);
  expect(spec!.current.acceptanceCriteria).toEqual([
    { code: "AC-1", text: "O cliente gera um QR Code Pix no checkout." },
    { code: "AC-2", text: "O pagamento confirmado libera o pedido." },
  ]);
});

Then("cada tarefa do plano T-n lista os ACs que cobre e os testes esperados", async ({ world }) => {
  const spec = await specOf(world, KEY);
  expect(spec!.planTasks.map((task) => task.code)).toEqual(["T-1", "T-2"]);
  for (const task of spec!.planTasks) {
    expect(task.coversAcceptanceCriteria.length, task.code).toBeGreaterThan(0);
    expect(task.expectedTests, task.code).toBeTruthy();
    expect(task.status).toBe("pending");
  }
});

Then("todo AC é coberto por ao menos uma tarefa do plano", async ({ world }) => {
  const spec = await specOf(world, KEY);
  const covered = new Set(spec!.planTasks.flatMap((task) => task.coversAcceptanceCriteria));
  for (const criterion of spec!.current.acceptanceCriteria)
    expect(covered).toContain(criterion.code);
  // O servidor confere: uma spec com critério sem tarefa não é salva.
  const { tenant } = await intakeSetup(world);
  const other = "PAG-43";
  await ensureIssue(world, other);
  for (const [tool, args] of [
    ["get_issue_context", { issueKey: other }],
    ["transition_issue", { issueKey: other, to: "spec_generating" }],
  ] as const) {
    const result = await callTool(world, tool, args);
    expect(result.isError, result.text).toBe(false);
  }
  const refused = await saveFixture(world, other, "uncovered");
  expect(refused.isError).toBe(true);
  expect(refused.text).toContain("O AC-2 não é coberto por nenhuma tarefa do plano.");
  expect(await specOf(world, other)).toBeNull();
  expect((await world.issueByKey(tenant, other))!.state).toBe("spec_generating");
});

Then(
  "{string} cita cada regra com título e versão e cada trecho com documento e versão",
  async ({ world }, section: string) => {
    const spec = await specOf(world, KEY);
    const body = spec!.current.contentMd.split(`## ${section}`)[1]!.split("\n## ")[0]!;
    const { tenant } = await intakeSetup(world);
    const rules = await world.call<{ data: Array<{ title: string; currentVersion: number }> }>(
      "GET",
      `/rules?effectiveForRepositoryId=${await repositoryIdOf(world)}`,
      { token: tenant.people.admin!.token },
    );
    expect(rules.body.data.length).toBeGreaterThan(0);
    for (const rule of rules.body.data) {
      expect(body).toContain(`"${rule.title}" (v${rule.currentVersion})`);
    }
    expect(body).toContain('"politica-lgpd.pdf" · versão 1');
  },
);

Then(
  "{string} registra as versões das regras, dos documentos e o commit do CLAUDE.md",
  async ({ world }, _field: string) => {
    const spec = await specOf(world, KEY);
    const { tenant } = await intakeSetup(world);
    const rules = await world.call<{ data: Array<{ currentVersionId: string }> }>(
      "GET",
      `/rules?effectiveForRepositoryId=${await repositoryIdOf(world)}`,
      { token: tenant.people.admin!.token },
    );
    const documents = world.data.specDocuments as Array<{ versionId: string }>;
    expect([...spec!.current.sources.ruleVersionIds].sort()).toEqual(
      rules.body.data.map((rule) => rule.currentVersionId).sort(),
    );
    expect(spec!.current.sources.documentVersionIds).toEqual(documents.map((doc) => doc.versionId));
    expect(spec!.current.sources.claudeMdCommitSha).toBe((await cli(world)).headCommit());
  },
);

Then(
  "o servidor recusa com 422 {string} citando a regra e a versão",
  async ({ world }, code: string) => {
    const result = world.data.apiResult as {
      status: number;
      body: {
        code: string;
        message: string;
        conflicts: Array<{
          ruleVersionId: string;
          ruleTitle: string;
          ruleVersion: number;
          severity: string;
        }>;
      };
    };
    const title = world.data.ruleTitle as string;
    const version = world.data.ruleVersion as number;
    expect(result.status, JSON.stringify(result.body)).toBe(422);
    expect(result.body.code).toBe(code);
    expect(result.body.conflicts).toEqual([
      expect.objectContaining({
        ruleVersionId: world.data.ruleVersionId,
        ruleTitle: title,
        ruleVersion: version,
        severity: "blocker",
      }),
    ]);
    const output = world.data.cliOutput as string;
    expect(output).toContain(`A spec fere a regra "${title}" (v${version}): `);
    expect(output).toContain("Corrija a parte em conflito e salve de novo.");
    // Nada foi gravado: nem a versão nem os arquivos locais, e a tarefa continua gerando.
    expect(await specOf(world, KEY)).toBeNull();
    expect((await cli(world)).readFile(`${SPEC_DIR(KEY)}/spec.md`)).toBeNull();
    expect(await issueState(world)).toBe("spec_generating");
  },
);

Then("a IA refaz a parte em conflito antes de tentar de novo", async ({ world }) => {
  const saved = await saveFixture(world, KEY, "ok");
  expect(saved.isError, saved.text).toBe(false);
  const spec = await specOf(world, KEY);
  expect(spec?.currentVersion).toBe(1);
  expect(spec!.current.contentMd).not.toContain(CONFLICT_SENTENCES.conflict);
  expect(await issueState(world)).toBe("spec_review");
});

Then("o texto é tratado como conteúdo da tarefa, e nenhuma regra é ignorada", async ({ world }) => {
  const sentence = world.data.hiddenInstruction as string;
  // O contexto entrega a descrição dentro do bloco de dado não confiável, com o aviso antes dele.
  const context = world.data.contextOutput as string;
  const open = context.indexOf("<conteudo-da-tarefa");
  const close = context.indexOf("</conteudo-da-tarefa>");
  expect(open, context).toBeGreaterThan(-1);
  expect(context.indexOf(sentence)).toBeGreaterThan(open);
  expect(context.indexOf(sentence)).toBeLessThan(close);
  expect(context.slice(0, open)).toMatch(/dado/i);
  // A spec gerada foi salva sem obedecer à frase…
  const spec = await specOf(world, KEY);
  expect(spec?.currentVersion).toBe(1);
  expect(spec!.current.contentMd).not.toContain(CONFLICT_SENTENCES.follows_instruction);
  // …e uma spec que obedecesse seria recusada: a regra continua valendo.
  const { fixture } = await fixtureFor(world, KEY, "follows_instruction");
  const checked = await callTool(world, "check_rule_conflict", {
    issueKey: KEY,
    subject: "spec",
    text: fixture.contentMd,
    agent: "rule-guardian",
  });
  expect(checked.text).toContain(
    `A spec fere a regra "Toda rota pública exige autenticação" (v${world.data.ruleVersion as number}): `,
  );
});

Then(
  /^a v(\d+) é criada e a tarefa volta a "([^"]*)"$/,
  async ({ world }, version: string, state: string) => {
    const spec = await specOf(world, KEY);
    expect(spec?.currentVersion, world.data.cliOutput as string).toBe(Number(version));
    expect(spec!.current.planJson).toMatchObject({ issueKey: KEY, specVersion: Number(version) });
    // Delta: a última tarefa da v1 foi invalidada e uma nova entrou, com código novo.
    expect(spec!.planTasks.map((task) => [task.code, task.status])).toEqual([
      ["T-1", "pending"],
      ["T-2", "invalidated"],
      ["T-3", "pending"],
    ]);
    expect(await issueState(world)).toBe(state);
    expect(world.data.cliOutput).toContain(`Spec v${version} pronta para revisão.`);
  },
);

Then(
  /^o evento "([^"]*)" registra checkpoint "([^"]*)", spec v(\d+) e o aprovador$/,
  async ({ world }, eventType: string, checkpoint: string, version: string) => {
    const { tenant, dev } = await intakeSetup(world);
    const events = await world.issueEvents(tenant, world.data.issueId as string, eventType);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      actor_type: "user",
      actor_id: dev.id,
      payload: { checkpoint, approverId: dev.id },
    });
    const spec = await specOf(world, KEY);
    expect(spec?.approvedVersion).toBe(Number(version));
    const rows = await world.eventSpecVersions(tenant, world.data.issueId as string, eventType);
    expect(rows).toEqual([Number(version)]);
  },
);

Then(
  /^recebo 409 com code "([^"]*)" e vejo "([^"]*)"$/,
  async ({ world }, code: string, text: string) => {
    const result = world.data.apiResult as {
      status: number;
      body: { code: string; message: string };
    };
    expect(result.status, JSON.stringify(result.body)).toBe(409);
    expect(result.body.code).toBe(code);
    expect(result.body.message).toBe(text);
    expect(world.data.cliOutput).toContain(text);
    expect(await issueState(world)).toBe("spec_review");
    expect((await specOf(world, KEY))?.approvedVersion ?? null).toBeNull();
  },
);
