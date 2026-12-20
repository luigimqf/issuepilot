// Feature 011 (RF-017): salvar versão da spec (`save_spec`) e aprovar o plano (checkpoint 1).
// A validação de conflito roda no worker (ADR-0014): aqui a fila é simulada e o teste diz o veredito.
import {
  issueSchema,
  SPEC_LIMITS,
  SPEC_MESSAGES,
  specConflictText,
  specSchema,
  specVersionSchema,
  type SpecConflictTextInput,
} from "@issue-pilot/contracts";
import { specContentSha256 } from "@issue-pilot/contracts/spec-hash";
import type { RuleConflictJobData } from "@issue-pilot/domain";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  call,
  createTestApp,
  eventsOf,
  findIssue,
  issueCliToken,
  seedDocumentVersion,
  seedIssue,
  type TestApp,
} from "./helpers.js";
import {
  apiConflict,
  conflictOf,
  contentMd,
  generating,
  healthyTenant,
  linkRepository,
  ok,
  regenerate,
  resetQueue,
  reviewed,
  save,
  task,
  versionBody,
  type SpecFixture,
} from "./spec-helpers.js";

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.close());
beforeEach(() => resetQueue(t));

const getSpec = (f: SpecFixture, key: string) =>
  call(t.baseUrl, "GET", `/issues/${key}/spec`, { token: f.dev });

const eventsFor = async (f: SpecFixture, type: string, issueId: string) =>
  (await eventsOf(t.db, f.tenant.id, type)).filter((event) => event.issueId === issueId);

describe("POST /issues/{issueKey}/spec/versions", () => {
  // Detalhe menor da terceira revisão: antes, só o contexto conferia; quem salvasse sem ler o contexto passava.
  it("422 CONFIG_INCOMPLETE com pendência bloqueante, sem validar contra as regras; recusas baratas antes", async () => {
    const f = await healthyTenant(t);
    // acme/legacy não tem CLAUDE.md (pendência bloqueante), no mesmo projeto da tarefa.
    const legacy = await linkRepository(t, f.tenant, "Pagamentos", "acme/legacy");
    const issue = await generating(t, f);
    const res = await save(t, f, issue.externalKey, versionBody(f, { repositoryId: legacy }));
    expect(res.status, JSON.stringify(res.body)).toBe(422);
    const body = res.body as unknown as {
      code: string;
      message: string;
      checks: Array<{ key: string }>;
    };
    expect(body.code).toBe("CONFIG_INCOMPLETE");
    expect(body.message).toBe(
      "Há pendências bloqueantes na configuração. Rode /issue-pilot:doc para ver como resolver.",
    );
    expect(body.checks.map((check) => check.key)).toContain("claude_md.present");
    expect(t.workflowQueue.conflictChecks).toEqual([]);
    expect((await findIssue(t.db, f.tenant.id, issue.id))!.state).toBe("spec_generating");
    // Conteúdo inválido continua recusado antes (400), sem olhar a configuração.
    const invalid = await save(
      t,
      f,
      issue.externalKey,
      versionBody(f, { repositoryId: legacy, planTasks: [task("T-1", ["AC-1"])] }),
    );
    expect(invalid.status).toBe(400);
  });

  it("201: grava a v1 com o plano, o hash calculado pelo servidor e leva a tarefa a spec_review", async () => {
    const f = await healthyTenant(t);
    const issue = await generating(t, f);
    const doc = await seedDocumentVersion(t.db, f.tenant);
    const sources = {
      ruleVersionIds: [f.ruleVersionId],
      documentVersionIds: [doc.versionId],
      claudeMdCommitSha: "abc123",
    };
    const body = versionBody(f, { sources });
    const res = await save(t, f, issue.externalKey, body);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const spec = specSchema.parse(res.body);
    expect(spec).toMatchObject({
      issueKey: issue.externalKey,
      currentVersion: 1,
      approvedVersion: null,
    });
    expect(spec.current).toMatchObject({
      version: 1,
      repositoryId: f.repositoryId,
      contentMd: contentMd(),
      acceptanceCriteria: body.acceptanceCriteria,
      sources,
      createdBy: f.tenant.users.dev!.id,
    });
    // O `plan.json` é montado pelo servidor: o que veio, mais a chave, a versão e o plano resultante.
    const planTask = (code: string, ac: string) => ({
      code,
      description: `Tarefa ${code}`,
      coversAcceptanceCriteria: [ac],
      expectedTests: `Teste de ${code}.`,
      status: "pending",
    });
    expect(spec.current.planJson).toEqual({
      notes: "plano",
      issueKey: issue.externalKey,
      specVersion: 1,
      tasks: [planTask("T-1", "AC-1"), planTask("T-2", "AC-2")],
    });
    expect(spec.current.contentSha256).toBe(specContentSha256(contentMd(), spec.current.planJson));
    expect(
      spec.planTasks.map((item) => [item.code, item.status, item.introducedInVersion]),
    ).toEqual([
      ["T-1", "pending", 1],
      ["T-2", "pending", 1],
    ]);
    const after = await findIssue(t.db, f.tenant.id, issue.id);
    expect(after).toMatchObject({
      state: "spec_review",
      previousState: null,
      externalSyncStatus: "pending",
    });
    expect(t.workflowQueue.syncFor(issue.id)).toHaveLength(1);
    // O veredito foi pedido para a spec com os critérios e as tarefas novas, no repositório informado.
    expect(t.workflowQueue.conflictChecks).toEqual([
      {
        tenantId: f.tenant.id,
        issueId: issue.id,
        repositoryId: f.repositoryId,
        subject: "spec",
        text: specConflictText({
          contentMd: contentMd(),
          acceptanceCriteria: versionBody(f).acceptanceCriteria,
          planTasks: [task("T-1", ["AC-1"]), task("T-2", ["AC-2"])],
        }),
      },
    ]);
  });

  it("o veredito também julga as tarefas novas do plano: tarefa que fere regra e não está no spec.md é recusada", async () => {
    const f = await healthyTenant(t);
    const issue = await generating(t, f);
    const sentence = "Gravar o CPF do cliente no log de auditoria.";
    // O "worker" aponta conflito quando a frase aparece no texto julgado.
    t.workflowQueue.conflictResult = (job) =>
      job.text.includes(sentence)
        ? { status: "ok", conflicts: [conflictOf(f)] }
        : { status: "ok", conflicts: [] };
    const body = versionBody(f, {
      planTasks: [task("T-1", ["AC-1"]), task("T-2", ["AC-2"], sentence)],
    });
    expect(body.contentMd).not.toContain(sentence);
    const res = await save(t, f, issue.externalKey, body);
    expect(res.status).toBe(422);
    expect(res.body.code).toBe("RULE_CONFLICT");
    expect(t.workflowQueue.conflictChecks[0]!.text).toContain(`- T-2 (AC-2): ${sentence}`);
    expect((await getSpec(f, issue.externalKey)).status).toBe(404);
  });

  it("400 para tarefa nova sem testes esperados, com o texto aprovado", async () => {
    const f = await healthyTenant(t);
    const issue = await generating(t, f);
    const { expectedTests: _tests, ...withoutTests } = task("T-2", ["AC-2"]);
    const res = await save(
      t,
      f,
      issue.externalKey,
      // T-1 cobre os dois critérios: a única recusa é a da tarefa sem testes.
      versionBody(f, { planTasks: [task("T-1", ["AC-1", "AC-2"]), withoutTests] }),
    );
    expect(res.status).toBe(400);
    expect(res.body.message).toBe(
      "A tarefa nova T-2 precisa de descrição, de ao menos um critério de aceite e dos testes esperados.",
    );
    expect(t.workflowQueue.conflictChecks).toEqual([]);
  });

  it("repositório desvinculado enquanto a API espera o veredito: 404 e nada é gravado", async () => {
    const f = await healthyTenant(t);
    const issue = await generating(t, f);
    t.workflowQueue.onConflictCheck = async () => {
      await ok(
        call(t.baseUrl, "DELETE", `/repositories/${f.repositoryId}`, { token: f.admin }),
        204,
      );
    };
    const res = await save(t, f, issue.externalKey, versionBody(f));
    expect(res.status).toBe(404);
    expect((await findIssue(t.db, f.tenant.id, issue.id))!.state).toBe("spec_generating");
    expect((await getSpec(f, issue.externalKey)).status).toBe(404);
    expect(await eventsFor(f, "spec.version_created", issue.id)).toEqual([]);
  });

  it("o cliente não escolhe a chave, a versão nem as tarefas do plan.json", async () => {
    const f = await healthyTenant(t);
    const issue = await generating(t, f);
    const planJson = { issueKey: "OUTRA-1", specVersion: 99, tasks: [{ code: "T-9" }], notes: "n" };
    const spec = specSchema.parse(
      await ok(save(t, f, issue.externalKey, versionBody(f, { planJson })), 201),
    );
    expect(spec.current.planJson).toMatchObject({
      issueKey: issue.externalKey,
      specVersion: 1,
      notes: "n",
    });
    const tasks = spec.current.planJson.tasks as Array<{ code: string }>;
    expect(tasks.map((item) => item.code)).toEqual(["T-1", "T-2"]);
  });

  it("eventos: spec.version_created e a transição com o ator spec-writer em nome do dev, com ou sem o header", async () => {
    const f = await healthyTenant(t);
    const cli = await issueCliToken(t.baseUrl, f.dev);
    const withHeader = await generating(t, f);
    const withoutHeader = await generating(t, f);
    await ok(
      save(t, f, withHeader.externalKey, versionBody(f), {
        token: cli.token,
        headers: { "x-issue-pilot-agent": "spec-writer" },
      }),
      201,
    );
    await ok(save(t, f, withoutHeader.externalKey, versionBody(f)), 201);
    for (const issue of [withHeader, withoutHeader]) {
      const [created] = await eventsFor(f, "spec.version_created", issue.id);
      expect(created).toMatchObject({
        actorType: "agent",
        actorId: "spec-writer",
        onBehalfOfUserId: f.tenant.users.dev!.id,
        projectId: f.projectId,
        specVersion: 1,
        ruleVersionIds: [f.ruleVersionId],
        payload: {
          repositoryId: f.repositoryId,
          baseVersion: 0,
          tasksAdded: 2,
          tasksInvalidated: 0,
          warningRuleVersionIds: [],
        },
      });
      // Nunca o conteúdo da spec.
      expect(JSON.stringify(created!.payload)).not.toContain("Texto de");
      const [transition] = await eventsFor(f, "issue.transitioned", issue.id);
      expect(transition).toMatchObject({
        actorType: "agent",
        actorId: "spec-writer",
        onBehalfOfUserId: f.tenant.users.dev!.id,
        fromState: "spec_generating",
        toState: "spec_review",
        payload: { trigger: "spec_saved", specVersion: 1 },
      });
    }
  });

  it("v2 é um delta: mantém, invalida e acrescenta; código usado não volta; tarefa ausente fica como está", async () => {
    const f = await healthyTenant(t);
    const issue = await reviewed(t, f, 1);
    const key = issue.externalKey;
    await regenerate(t, f, key);
    const reused = await save(
      t,
      f,
      key,
      versionBody(f, { baseVersion: 1, planTasks: [task("T-2", ["AC-2"])] }),
    );
    expect(reused.status).toBe(400);
    expect(reused.body.message).toBe("O código T-2 já foi usado nesta spec.");
    const v2 = specSchema.parse(
      await ok(
        save(
          t,
          f,
          key,
          versionBody(f, {
            baseVersion: 1,
            contentMd: contentMd("v2"),
            planTasks: [{ code: "T-2", action: "invalidate" }, task("T-3", ["AC-2"])],
          }),
        ),
        201,
      ),
    );
    expect(v2.currentVersion).toBe(2);
    expect(
      v2.planTasks.map((item) => [
        item.code,
        item.status,
        item.introducedInVersion,
        item.invalidatedInVersion,
      ]),
    ).toEqual([
      ["T-1", "pending", 1, null],
      ["T-2", "invalidated", 1, 2],
      ["T-3", "pending", 2, null],
    ]);
    expect(v2.current.planJson).toMatchObject({ specVersion: 2 });
    const tasks = v2.current.planJson.tasks as Array<{ code: string; status: string }>;
    expect(tasks.map((item) => [item.code, item.status])).toEqual([
      ["T-1", "pending"],
      ["T-2", "invalidated"],
      ["T-3", "pending"],
    ]);
    const created = await eventsFor(f, "spec.version_created", issue.id);
    expect(created.find((event) => event.specVersion === 2)!.payload).toMatchObject({
      baseVersion: 1,
      tasksAdded: 1,
      tasksInvalidated: 1,
    });
    // A v1 continua legível, imutável.
    const v1 = specVersionSchema.parse(
      await ok(call(t.baseUrl, "GET", `/issues/${key}/spec/versions/1`, { token: f.dev })),
    );
    expect(v1.contentMd).toBe(contentMd());
    expect(v1.planJson).toMatchObject({ specVersion: 1 });
  });

  it("400 de conteúdo, com os textos da spec: seções, AC sem tarefa, AC inexistente", async () => {
    const f = await healthyTenant(t);
    const issue = await generating(t, f);
    const cases: Array<[Record<string, unknown>, string]> = [
      [
        { contentMd: "# Spec\n\n## Contexto\n\nx\n\n## Design técnico\n\ny" },
        "Faltam seções na spec: Regras aplicáveis, Plano, Histórico.",
      ],
      [{ planTasks: [task("T-1", ["AC-1"])] }, "O AC-2 não é coberto por nenhuma tarefa do plano."],
      [
        { planTasks: [task("T-1", ["AC-1", "AC-2"]), task("T-2", ["AC-9"])] },
        "A tarefa T-2 cita um critério que não existe: AC-9.",
      ],
    ];
    for (const [overrides, message] of cases) {
      const res = await save(t, f, issue.externalKey, versionBody(f, overrides));
      expect(res.status, message).toBe(400);
      expect(res.body.code).toBe("VALIDATION_ERROR");
      expect(res.body.message).toBe(message);
      expect(res.body.details!.map((detail) => detail.message)).toEqual([message]);
    }
    // Dois problemas: os dois textos, na mensagem e nos detalhes.
    const both = await save(
      t,
      f,
      issue.externalKey,
      versionBody(f, { contentMd: "# Spec", planTasks: [task("T-1", ["AC-1"])] }),
    );
    expect(both.body.details).toHaveLength(2);
    expect(both.body.message).toContain("Faltam seções na spec: ");
    expect(both.body.message).toContain("O AC-2 não é coberto por nenhuma tarefa do plano.");
    // Entrada fora do schema (sem ACs; texto acima do limite) também é 400.
    const noCriteria = await save(
      t,
      f,
      issue.externalKey,
      versionBody(f, { acceptanceCriteria: [] }),
    );
    expect(noCriteria.status).toBe(400);
    const tooLong = await save(
      t,
      f,
      issue.externalKey,
      versionBody(f, { contentMd: "x".repeat(100_001) }),
    );
    expect(tooLong.status).toBe(400);
    // Código com zero à esquerda: `T-01` seria outro texto para `T-1` e furaria "código nunca reaproveitado".
    for (const overrides of [
      { planTasks: [task("T-1", ["AC-1"]), task("T-01", ["AC-2"])] },
      {
        acceptanceCriteria: [
          { code: "AC-1", text: "Gera o QR Code." },
          { code: "AC-01", text: "Libera o pedido." },
        ],
      },
      { planTasks: [task("T-1", ["AC-1"]), task("T-2", ["AC-02"])] },
    ]) {
      const res = await save(t, f, issue.externalKey, versionBody(f, overrides));
      expect(res.status, JSON.stringify(overrides)).toBe(400);
    }
    // Nada foi gravado nem julgado, e a tarefa continua gerando.
    expect(t.workflowQueue.conflictChecks).toEqual([]);
    expect((await findIssue(t.db, f.tenant.id, issue.id))!.state).toBe("spec_generating");
    expect((await getSpec(f, issue.externalKey)).status).toBe(404);
  });

  it("400 quando as fontes citam versão de regra ou de documento que não existe no tenant", async () => {
    const f = await healthyTenant(t);
    const other = await healthyTenant(t);
    const issue = await generating(t, f);
    const otherDoc = await seedDocumentVersion(t.db, other.tenant);
    const base = { ruleVersionIds: [], documentVersionIds: [], claudeMdCommitSha: "abc" };
    for (const sources of [
      { ...base, ruleVersionIds: [other.ruleVersionId] },
      { ...base, documentVersionIds: [otherDoc.versionId] },
      { ...base, ruleVersionIds: [uuidv7()] },
    ]) {
      const res = await save(t, f, issue.externalKey, versionBody(f, { sources }));
      expect(res.status, JSON.stringify(sources)).toBe(400);
      expect(res.body.code).toBe("VALIDATION_ERROR");
    }
    expect(t.workflowQueue.conflictChecks).toEqual([]);
  });

  it("403 sem pipeline.execute; 404 fora do projeto; 409 de repositório de outro projeto", async () => {
    const f = await healthyTenant(t);
    const issue = await generating(t, f);
    const key = issue.externalKey;
    const as = (who: string) => ({ token: f.tenant.users[who]!.token });
    expect((await save(t, f, key, versionBody(f), as("po"))).status).toBe(403);
    expect((await save(t, f, key, versionBody(f), as("auditor"))).status).toBe(403);
    expect((await save(t, f, key, versionBody(f), as("devCrm"))).status).toBe(404);
    expect((await save(t, f, "PAG-999999", versionBody(f))).status).toBe(404);
    expect((await save(t, f, key, versionBody(f, { repositoryId: uuidv7() }))).status).toBe(404);
    const crm = await linkRepository(t, f.tenant, "CRM", "acme/checkout");
    const res = await save(t, f, key, versionBody(f, { repositoryId: crm }));
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({
      code: "CONFLICT",
      message: SPEC_MESSAGES.repositoryOfAnotherProject(key),
    });
    expect(t.workflowQueue.conflictChecks).toEqual([]);
  });

  it("409 INVALID_TRANSITION fora de spec_generating; 409 STALE_SPEC_VERSION com a base atrasada ou inexistente", async () => {
    const f = await healthyTenant(t);
    for (const state of ["ready", "spec_review", "implementing"] as const) {
      const issue = await seedIssue(t.db, f.tenant, "Pagamentos", state);
      const res = await save(t, f, issue.externalKey, versionBody(f));
      expect(res.status, state).toBe(409);
      expect(res.body).toMatchObject({
        code: "INVALID_TRANSITION",
        message: `Não é possível passar de ${state} para spec_review.`,
      });
    }
    const issue = await reviewed(t, f, 2);
    await regenerate(t, f, issue.externalKey);
    t.workflowQueue.conflictChecks.length = 0;
    for (const baseVersion of [0, 1, 7]) {
      const res = await save(
        t,
        f,
        issue.externalKey,
        versionBody(f, { baseVersion, planTasks: [] }),
      );
      expect(res.status, String(baseVersion)).toBe(409);
      expect(res.body).toEqual({
        code: "STALE_SPEC_VERSION",
        message: "Existe uma versão mais nova da spec (v2). Gere a spec de novo a partir dela.",
      });
    }
    // A recusa vem antes de pedir o veredito: nenhuma chamada de IA à toa.
    expect(t.workflowQueue.conflictChecks).toEqual([]);
  });

  it("texto julgado acima de 100 mil caracteres (spec + critérios + tarefas novas): 400 sem pedir veredito", async () => {
    const f = await healthyTenant(t);
    const issue = await generating(t, f);
    t.workflowQueue.conflictChecks.length = 0;
    // Cada campo dentro do próprio limite; a soma passa.
    const judged = (b: ReturnType<typeof versionBody>) =>
      specConflictText(b as unknown as SpecConflictTextInput);
    // O `spec.md` no limite do campo (100 mil); com os critérios e as tarefas novas, a soma passa.
    const full = contentMd("x".repeat(SPEC_LIMITS.contentMd - contentMd().length));
    expect(full.length).toBe(SPEC_LIMITS.contentMd);
    const body = versionBody(f, { contentMd: full });
    expect(judged(body).length).toBeGreaterThan(SPEC_LIMITS.conflictText);
    const res = await save(t, f, issue.externalKey, body);
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({
      code: "VALIDATION_ERROR",
      message: SPEC_MESSAGES.specTooLong,
    });
    expect(t.workflowQueue.conflictChecks).toEqual([]);
    // No limite, salva.
    const fits = versionBody(f);
    const room = SPEC_LIMITS.conflictText - judged(fits).length;
    const atLimit = versionBody(f, { contentMd: contentMd("x".repeat(room - 2)) });
    expect(judged(atLimit).length).toBeLessThanOrEqual(SPEC_LIMITS.conflictText);
    await ok(save(t, f, issue.externalKey, atLimit), 201);
  });

  it("corrida: outra sessão salva enquanto esta espera o veredito; a segunda recebe 409 e nada é gravado em dobro", async () => {
    const f = await healthyTenant(t);
    const issue = await generating(t, f);
    let raced = false;
    t.workflowQueue.onConflictCheck = async (job: RuleConflictJobData) => {
      if (raced || job.issueId !== issue.id) return;
      raced = true;
      // A outra sessão passa inteira (o veredito dela não dispara este gancho de novo).
      const other = versionBody(f, { contentMd: contentMd("outra sessão") });
      await ok(save(t, f, issue.externalKey, other), 201);
    };
    const res = await save(t, f, issue.externalKey, versionBody(f));
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("INVALID_TRANSITION");
    const spec = specSchema.parse(await ok(getSpec(f, issue.externalKey)));
    expect(spec.currentVersion).toBe(1);
    expect(spec.current.contentMd).toBe(contentMd("outra sessão"));
    expect(spec.planTasks).toHaveLength(2);
    expect(await eventsFor(f, "spec.version_created", issue.id)).toHaveLength(1);
  });

  it("422 RULE_CONFLICT com regra blocker: cita a regra e a versão, e nada é gravado", async () => {
    const f = await healthyTenant(t);
    const issue = await generating(t, f);
    const second = {
      ...conflictOf(f),
      ruleVersionId: uuidv7(),
      ruleTitle: "Toda rota pública exige autenticação",
      ruleVersion: 4,
      explanation: "Desliga o login.",
    };
    t.workflowQueue.conflictResult = {
      status: "ok",
      conflicts: [conflictOf(f), conflictOf(f, "warning"), second],
    };
    const res = await save(t, f, issue.externalKey, versionBody(f));
    expect(res.status).toBe(422);
    expect(res.body.code).toBe("RULE_CONFLICT");
    expect(res.body.message).toBe(
      [
        `A spec fere a regra "${f.ruleTitle}" (v1): A spec prevê registrar o CPF nos logs.`,
        'A spec fere a regra "Toda rota pública exige autenticação" (v4): Desliga o login.',
        "Corrija a parte em conflito e salve de novo.",
      ].join("\n"),
    );
    // Só as regras blocker entram na recusa.
    expect(res.body.conflicts).toEqual([apiConflict(conflictOf(f)), apiConflict(second)]);
    expect((await findIssue(t.db, f.tenant.id, issue.id))!.state).toBe("spec_generating");
    expect((await getSpec(f, issue.externalKey)).status).toBe(404);
    expect(await eventsFor(f, "spec.version_created", issue.id)).toEqual([]);
    expect(t.workflowQueue.syncFor(issue.id)).toEqual([]);
  });

  it("regra warning não impede: a versão é salva e a regra fica no evento", async () => {
    const f = await healthyTenant(t);
    const issue = await generating(t, f);
    t.workflowQueue.conflictResult = { status: "ok", conflicts: [conflictOf(f, "warning")] };
    await ok(save(t, f, issue.externalKey, versionBody(f)), 201);
    const [event] = await eventsFor(f, "spec.version_created", issue.id);
    expect(event!.payload).toMatchObject({ warningRuleVersionIds: [f.ruleVersionId] });
  });

  it("503 quando a validação não respondeu: nada é gravado e a chamada pode ser repetida", async () => {
    const f = await healthyTenant(t);
    const issue = await generating(t, f);
    for (const status of ["timeout", "unavailable"] as const) {
      t.workflowQueue.conflictResult = { status };
      const res = await save(t, f, issue.externalKey, versionBody(f));
      expect(res.status, status).toBe(503);
      expect(res.body).toMatchObject({
        code: "SERVICE_UNAVAILABLE",
        message: SPEC_MESSAGES.conflictCheckUnavailable,
      });
    }
    expect((await findIssue(t.db, f.tenant.id, issue.id))!.state).toBe("spec_generating");
    t.workflowQueue.conflictResult = { status: "ok", conflicts: [] };
    await ok(save(t, f, issue.externalKey, versionBody(f)), 201);
  });
});

describe("POST /issues/{issueKey}/approvals", () => {
  const approve = (f: SpecFixture, key: string, body: Record<string, unknown>, token = f.dev) =>
    call(t.baseUrl, "POST", `/issues/${key}/approvals`, { token, body });

  it("200: grava a versão aprovada, a transição e o checkpoint.approved", async () => {
    const f = await healthyTenant(t);
    const issue = await reviewed(t, f, 2);
    t.workflowQueue.syncJobs.length = 0;
    const res = await approve(f, issue.externalKey, { checkpoint: "plan", specVersion: 2 });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(issueSchema.parse(res.body)).toMatchObject({
      key: issue.externalKey,
      state: "spec_approved",
    });
    const spec = specSchema.parse(await ok(getSpec(f, issue.externalKey)));
    expect(spec.approvedVersion).toBe(2);
    const [approved] = await eventsFor(f, "checkpoint.approved", issue.id);
    expect(approved).toMatchObject({
      actorType: "user",
      actorId: f.tenant.users.dev!.id,
      projectId: f.projectId,
      specVersion: 2,
      payload: { checkpoint: "plan", approverId: f.tenant.users.dev!.id },
    });
    const transitions = await eventsFor(f, "issue.transitioned", issue.id);
    expect(transitions.at(-1)).toMatchObject({
      actorType: "user",
      actorId: f.tenant.users.dev!.id,
      fromState: "spec_review",
      toState: "spec_approved",
      payload: { trigger: "checkpoint", checkpoint: "plan", specVersion: 2 },
    });
    expect(t.workflowQueue.syncFor(issue.id)).toHaveLength(1);
  });

  it("quem aprova é sempre o usuário, mesmo com o header de agente", async () => {
    const f = await healthyTenant(t);
    const issue = await reviewed(t, f, 1);
    const cli = await issueCliToken(t.baseUrl, f.dev);
    const res = await call(t.baseUrl, "POST", `/issues/${issue.externalKey}/approvals`, {
      token: cli.token,
      headers: { "x-issue-pilot-agent": "spec-writer" },
      body: { checkpoint: "plan", specVersion: 1 },
    });
    expect(res.status).toBe(200);
    const [approved] = await eventsFor(f, "checkpoint.approved", issue.id);
    expect(approved).toMatchObject({ actorType: "user", actorId: f.tenant.users.dev!.id });
    const transitions = await eventsFor(f, "issue.transitioned", issue.id);
    expect(transitions.at(-1)).toMatchObject({ actorType: "user", toState: "spec_approved" });
  });

  it("409 STALE_SPEC_VERSION quando a versão revisada não é a atual; nada muda", async () => {
    const f = await healthyTenant(t);
    const issue = await reviewed(t, f, 3);
    for (const specVersion of [2, 9]) {
      const res = await approve(f, issue.externalKey, { checkpoint: "plan", specVersion });
      expect(res.status).toBe(409);
      expect(res.body).toEqual({
        code: "STALE_SPEC_VERSION",
        message: "Existe uma versão mais nova da spec (v3). Revise-a antes de aprovar.",
      });
    }
    expect((await findIssue(t.db, f.tenant.id, issue.id))!.state).toBe("spec_review");
    expect(await eventsFor(f, "checkpoint.approved", issue.id)).toEqual([]);
    const spec = specSchema.parse(await ok(getSpec(f, issue.externalKey)));
    expect(spec.approvedVersion).toBeNull();
  });

  it("409 INVALID_TRANSITION fora de spec_review (e em spec_review sem spec); aprovar duas vezes não repete", async () => {
    const f = await healthyTenant(t);
    for (const state of ["ready", "spec_generating", "spec_review", "implementing"] as const) {
      const issue = await seedIssue(t.db, f.tenant, "Pagamentos", state);
      const res = await approve(f, issue.externalKey, { checkpoint: "plan", specVersion: 1 });
      expect(res.status, state).toBe(409);
      expect(res.body).toMatchObject({ code: "INVALID_TRANSITION" });
    }
    const issue = await reviewed(t, f, 1);
    const body = { checkpoint: "plan", specVersion: 1 };
    expect((await approve(f, issue.externalKey, body)).status).toBe(200);
    const again = await approve(f, issue.externalKey, body);
    expect(again.status).toBe(409);
    expect(again.body).toEqual({
      code: "INVALID_TRANSITION",
      message: "Não é possível passar de spec_approved para spec_approved.",
    });
    expect(await eventsFor(f, "checkpoint.approved", issue.id)).toHaveLength(1);
  });

  it("409 para checkpoint que não é o do estado; 400 para corpo inválido; 403 e 404 de acesso", async () => {
    const f = await healthyTenant(t);
    const issue = await reviewed(t, f, 1);
    const key = issue.externalKey;
    // Feature 014: os checkpoints 2 e 3 existem, mas cada um só vale no estado dele.
    for (const checkpoint of ["implementation", "pull_request"]) {
      const res = await approve(f, key, { checkpoint, specVersion: 1 });
      expect(res.status, checkpoint).toBe(409);
      expect((res.body as { code?: string }).code).toBe("INVALID_TRANSITION");
    }
    for (const body of [
      { checkpoint: "merge", specVersion: 1 },
      { checkpoint: "plan" },
      { checkpoint: "plan", specVersion: 0 },
    ]) {
      expect((await approve(f, key, body)).status, JSON.stringify(body)).toBe(400);
    }
    const body = { checkpoint: "plan", specVersion: 1 };
    expect((await approve(f, key, body, f.tenant.users.po!.token)).status).toBe(403);
    expect((await approve(f, key, body, f.tenant.users.auditor!.token)).status).toBe(403);
    expect((await approve(f, key, body, f.tenant.users.devCrm!.token)).status).toBe(404);
    expect((await approve(f, "PAG-999999", body)).status).toBe(404);
    expect((await findIssue(t.db, f.tenant.id, issue.id))!.state).toBe("spec_review");
  });
});
