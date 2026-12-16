// Feature 010: entrada na pipeline e Definition of Ready no worker (ADR-0013), contra Postgres real e o fake
// do Jira. Cada tenant tem o próprio site no fake.
import {
  createDbClient,
  eventsRepo,
  identityRepo,
  feedbacksRepo,
  issuesRepo,
  scopeChangesRepo,
  issueTemplatesRepo,
  projectsRepo,
  type DbClient,
} from "@issue-pilot/db";
import type { IssueCommentJobData, IssueType } from "@issue-pilot/domain";
import {
  createIntegrationProviders,
  type IntegrationProviders,
  type TrackerIssue,
} from "@issue-pilot/integrations";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  intakeIssueByKey,
  processAssignedIntake,
  processIssueIntake,
  type IssueIntakeDeps,
} from "../src/workflow/issue-intake.js";
import {
  eventsOf,
  seedWorkflowIssue,
  seedWorkflowTenant,
  syncRecorder,
  testVault,
  type SeedContext,
  type WorkflowTenant,
} from "./workflow-helpers.js";

let db: DbClient;
let providers: IntegrationProviders;
let ctx: SeedContext;

beforeAll(() => {
  db = createDbClient(process.env.DATABASE_URL!, { max: 3 });
  providers = createIntegrationProviders({ INTEGRATIONS_PROVIDER: "fake", NODE_ENV: "test" });
  ctx = { db, providers, vault: testVault() };
});

afterAll(() => db.close());

const SECTIONS = ["Contexto", "Regras de negócio", "Critérios de aceite"];
const describeWith = (labels: string[]) => labels.map((l) => `## ${l}\n\nTexto.`).join("\n\n");

function harness() {
  const sync = syncRecorder();
  const comments: IssueCommentJobData[] = [];
  const cancelled: IssueCommentJobData[] = [];
  const deps: IssueIntakeDeps = {
    db,
    providers,
    vault: ctx.vault,
    enqueueIssueSync: sync.enqueue,
    enqueueIssueComment: async (job) => {
      comments.push(job);
    },
    cancelIssueComment: async (job) => {
      cancelled.push(job);
    },
  };
  return { deps, sync, comments, cancelled };
}

async function template(t: WorkflowTenant, issueType: IssueType, required: string[]) {
  return db.withTenant(t.tenantId, (tx) =>
    issueTemplatesRepo.insertTemplate(tx, {
      id: uuidv7(),
      tenantId: t.tenantId,
      projectId: null,
      issueType,
      fields: [
        ...required.map((label, i) => ({
          key: `campo_${i}`,
          label,
          required: true,
          help: null,
          example: null,
        })),
        { key: "notas", label: "Notas", required: false, help: null, example: null },
      ],
      createdBy: t.userId,
    }),
  );
}

let seq = 1000;
/** Tarefa no fake do Jira (não no banco): com a label, do tipo Story e completa, salvo o que for trocado. */
function jira(t: WorkflowTenant, overrides: Partial<TrackerIssue> = {}): TrackerIssue {
  seq += 1;
  const key = overrides.key ?? `PAG-${seq}`;
  const issue: TrackerIssue = {
    id: `ext-${uuidv7()}`,
    key,
    projectKey: key.split("-")[0]!,
    issueType: "Story",
    summary: `Tarefa ${key}`,
    description: describeWith(SECTIONS),
    status: { id: "10000", name: "A fazer" },
    labels: ["issue-pilot"],
    priority: "High",
    url: `https://acme.atlassian.net/browse/${key}`,
    assignee: null,
    updatedAt: new Date("2026-12-10T12:00:00.000Z"),
    ...overrides,
  };
  providers.fake!.state.seedIssue(t.siteId, issue);
  return issue;
}

const edit = (t: WorkflowTenant, issue: TrackerIssue, changes: Partial<TrackerIssue>) => {
  const edited = { ...issue, ...changes, updatedAt: new Date() };
  providers.fake!.state.seedIssue(t.siteId, edited);
  return edited;
};

/** Feedback de mudança de escopo com a mudança pendente (feature 012). */
async function seedScopeChange(t: WorkflowTenant, issueId: string): Promise<string> {
  const [feedbackId, scopeChangeId] = [uuidv7(), uuidv7()];
  await db.withTenant(t.tenantId, async (tx) => {
    await feedbacksRepo.insertFeedback(tx, {
      id: feedbackId,
      tenantId: t.tenantId,
      issueId,
      repositoryId: uuidv7(),
      checkpoint: "plan",
      source: "developer",
      authorUserId: t.userId,
      body: "não precisa mandar e-mail de confirmação",
      outcome: "scope_change",
    });
    await scopeChangesRepo.insertScopeChange(tx, {
      id: scopeChangeId,
      tenantId: t.tenantId,
      issueId,
      feedbackId,
      affectedAcceptanceCriteria: ["AC-2"],
      explanation: "Remove o AC-2.",
      returnState: "spec_review",
    });
  });
  return scopeChangeId;
}

const scopeChangeStatus = async (t: WorkflowTenant, id: string) =>
  (await db.withTenant(t.tenantId, (tx) => scopeChangesRepo.findScopeChange(tx, id)))?.scopeChange
    .status;

const byKey = (t: WorkflowTenant, key: string) =>
  db.withTenant(t.tenantId, (tx) => issuesRepo.findByKey(tx, key));

const webhook = { trigger: "webhook" as const, edited: true };

/**
 * Terminou dentro da janela? Para provar que a outra transação está esperando a trava da linha: sem a trava,
 * ela termina em poucos milissegundos; com a trava, só depois que a entrada faz o commit.
 */
async function settlesWithin(promise: Promise<unknown>, ms = 400): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const done = await Promise.race([
    promise.then(
      () => true,
      () => true,
    ),
    new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), ms);
    }),
  ]);
  clearTimeout(timer);
  return done;
}

describe("entrada de uma tarefa (intakeIssueByKey)", () => {
  it("sem a label: não entra, não comenta, não grava evento", async () => {
    const t = await seedWorkflowTenant(ctx);
    await template(t, "feature", SECTIONS);
    const issue = jira(t, { labels: [] });
    const { deps, sync, comments } = harness();
    const result = await intakeIssueByKey(
      deps,
      { tenantId: t.tenantId, issueKey: issue.key },
      webhook,
    );
    expect(result).toEqual({ status: "ok", outcome: "ignored" });
    expect(await byKey(t, issue.key)).toBeNull();
    expect(sync.jobs).toEqual([]);
    expect(comments).toEqual([]);
    expect(providers.fake!.state.comments.filter((c) => c.siteId === t.siteId)).toEqual([]);
  });

  it("completa: entra em ready com o espelho, os eventos e a sincronização; sem comentário", async () => {
    const t = await seedWorkflowTenant(ctx);
    const tpl = await template(t, "feature", SECTIONS);
    const issue = jira(t);
    const { deps, sync, comments } = harness();
    const result = await intakeIssueByKey(
      deps,
      { tenantId: t.tenantId, issueKey: issue.key },
      webhook,
    );
    expect(result).toEqual({ status: "ok", outcome: "imported" });
    const row = (await byKey(t, issue.key))!;
    expect(row).toMatchObject({
      projectId: t.projectId,
      externalProvider: "jira",
      externalId: issue.id,
      externalUrl: issue.url,
      title: issue.summary,
      issueType: "feature",
      priority: "High",
      state: "ready",
      dorResult: "passed",
      dorMissingFields: [],
      externalUpdatedAt: issue.updatedAt,
      assigneeUserId: null,
      externalSyncStatus: "pending",
    });
    expect(sync.jobs).toEqual([{ tenantId: t.tenantId, issueId: row.id }]);
    expect(comments).toEqual([]);
    const [imported] = await eventsOf(ctx, t, "issue.imported", row.id);
    expect(imported).toMatchObject({
      actorType: "webhook",
      actorId: "jira",
      projectId: t.projectId,
      payload: { issueType: "feature", state: "ready", trigger: "webhook" },
    });
    const [validated] = await eventsOf(ctx, t, "issue.dor_validated", row.id);
    expect(validated).toMatchObject({
      actorType: "system",
      payload: {
        result: "passed",
        missingFields: [],
        templateId: tpl.id,
        templateVersion: 1,
        trigger: "webhook",
      },
    });
    // O conteúdo da tarefa não vai para os eventos.
    expect(JSON.stringify([imported!.payload, validated!.payload])).not.toContain(issue.summary);
  });

  it("incompleta: entra em needs_info e pede o comentário com os campos que faltam", async () => {
    const t = await seedWorkflowTenant(ctx);
    await template(t, "feature", SECTIONS);
    const issue = jira(t, { description: describeWith(SECTIONS.slice(0, 2)) });
    const { deps, comments } = harness();
    await intakeIssueByKey(deps, { tenantId: t.tenantId, issueKey: issue.key }, webhook);
    const row = (await byKey(t, issue.key))!;
    expect(row).toMatchObject({
      state: "needs_info",
      dorResult: "missing_fields",
      dorMissingFields: ["Critérios de aceite"],
    });
    expect(comments).toHaveLength(1);
    expect(comments[0]).toMatchObject({
      tenantId: t.tenantId,
      issueId: row.id,
      body: "Esta tarefa ainda não pode entrar na pipeline. Faltam os campos: Critérios de aceite.",
    });
    const [requested] = await eventsOf(ctx, t, "issue.comment_requested", row.id);
    expect(requested).toMatchObject({
      actorType: "system",
      payload: { commentId: comments[0]!.commentId, reason: "dor" },
    });
    expect(JSON.stringify(requested!.payload)).not.toContain("Faltam");
  });

  it("campo opcional do template não conta; título de seção sem acento conta como preenchido", async () => {
    const t = await seedWorkflowTenant(ctx);
    await template(t, "feature", SECTIONS);
    const issue = jira(t, {
      description: "## Contexto\nA.\n\n## Regras de negocio\nB.\n\n## criterios de aceite\nC.",
    });
    const { deps } = harness();
    await intakeIssueByKey(deps, { tenantId: t.tenantId, issueKey: issue.key }, webhook);
    expect(await byKey(t, issue.key)).toMatchObject({ state: "ready", dorResult: "passed" });
  });

  it("tipo sem template: needs_info com o comentário de template ausente", async () => {
    const t = await seedWorkflowTenant(ctx);
    await template(t, "feature", SECTIONS);
    const issue = jira(t, { issueType: "Spike", description: "Investigar." });
    const { deps, comments } = harness();
    await intakeIssueByKey(deps, { tenantId: t.tenantId, issueKey: issue.key }, webhook);
    expect(await byKey(t, issue.key)).toMatchObject({
      issueType: "spike",
      state: "needs_info",
      dorResult: "no_template",
      dorMissingFields: [],
    });
    expect(comments.map((c) => c.body)).toEqual([
      "Não há template configurado para Spike. Fale com o PO responsável pelos templates.",
    ]);
  });

  it("template do projeto sobrepõe o padrão do tenant", async () => {
    const t = await seedWorkflowTenant(ctx);
    await template(t, "feature", SECTIONS);
    await db.withTenant(t.tenantId, (tx) =>
      issueTemplatesRepo.insertTemplate(tx, {
        id: uuidv7(),
        tenantId: t.tenantId,
        projectId: t.projectId,
        issueType: "feature",
        fields: [{ key: "risco", label: "Risco", required: true, help: null, example: null }],
        createdBy: t.userId,
      }),
    );
    const issue = jira(t);
    const { deps } = harness();
    await intakeIssueByKey(deps, { tenantId: t.tenantId, issueKey: issue.key }, webhook);
    expect(await byKey(t, issue.key)).toMatchObject({
      state: "needs_info",
      dorMissingFields: ["Risco"],
    });
  });

  it("tipo fora da tabela: não entra; comenta direto no Jira e registra, uma vez só", async () => {
    const t = await seedWorkflowTenant(ctx);
    const issue = jira(t, { issueType: "Epic" });
    const { deps, comments, sync } = harness();
    const first = await intakeIssueByKey(
      deps,
      { tenantId: t.tenantId, issueKey: issue.key },
      webhook,
    );
    expect(first).toEqual({ status: "ok", outcome: "skipped_unmapped" });
    await intakeIssueByKey(deps, { tenantId: t.tenantId, issueKey: issue.key }, webhook);
    expect(await byKey(t, issue.key)).toBeNull();
    expect(comments).toEqual([]);
    expect(sync.jobs).toEqual([]);
    const posted = providers.fake!.state.comments.filter((c) => c.siteId === t.siteId);
    expect(posted.map((c) => c.body)).toEqual([
      "O tipo Epic não é suportado pelo Issue-Pilot. Use Feature, Bug, Chore ou Spike.",
    ]);
    const skipped = await eventsOf(ctx, t, "issue.intake_skipped");
    expect(skipped).toHaveLength(1);
    expect(skipped[0]).toMatchObject({
      issueId: null,
      projectId: t.projectId,
      payload: {
        provider: "jira",
        externalId: issue.id,
        externalKey: issue.key,
        reason: "unmapped_type",
      },
    });
    expect(JSON.stringify(skipped[0]!.payload)).not.toContain("Epic");
  });

  it("projeto do Jira não mapeado: não entra", async () => {
    const t = await seedWorkflowTenant(ctx);
    const issue = jira(t, { key: `FIN-${seq + 1}` });
    const { deps } = harness();
    const result = await intakeIssueByKey(
      deps,
      { tenantId: t.tenantId, issueKey: issue.key },
      webhook,
    );
    expect(result).toEqual({ status: "ok", outcome: "ignored" });
    expect(await byKey(t, issue.key)).toBeNull();
  });

  it("PO completa a tarefa: needs_info → ready pela máquina de estados, com evento e nova sincronização", async () => {
    const t = await seedWorkflowTenant(ctx);
    await template(t, "feature", SECTIONS);
    const issue = jira(t, { description: describeWith(SECTIONS.slice(0, 2)) });
    const first = harness();
    await intakeIssueByKey(first.deps, { tenantId: t.tenantId, issueKey: issue.key }, webhook);
    edit(t, issue, { description: describeWith(SECTIONS), summary: "Título novo" });
    const { deps, sync, comments } = harness();
    const result = await intakeIssueByKey(
      deps,
      { tenantId: t.tenantId, issueKey: issue.key },
      webhook,
    );
    expect(result).toEqual({ status: "ok", outcome: "updated" });
    const row = (await byKey(t, issue.key))!;
    expect(row).toMatchObject({
      state: "ready",
      dorResult: "passed",
      dorMissingFields: [],
      title: "Título novo",
    });
    expect(comments).toEqual([]);
    expect(sync.jobs).toEqual([{ tenantId: t.tenantId, issueId: row.id }]);
    expect(sync.restarted).toEqual([row.id]);
    const [transition] = await eventsOf(ctx, t, "issue.transitioned", row.id);
    expect(transition).toMatchObject({
      fromState: "needs_info",
      toState: "ready",
      actorType: "system",
      actorId: "worker:issue.intake",
      payload: { trigger: "dor" },
    });
    expect(await eventsOf(ctx, t, "issue.dor_validated", row.id)).toHaveLength(2);
  });

  it("ready que perde uma seção volta a needs_info, com comentário (P1)", async () => {
    const t = await seedWorkflowTenant(ctx);
    await template(t, "feature", SECTIONS);
    const issue = jira(t);
    await intakeIssueByKey(harness().deps, { tenantId: t.tenantId, issueKey: issue.key }, webhook);
    edit(t, issue, { description: describeWith(SECTIONS.slice(1)) });
    const { deps, comments } = harness();
    await intakeIssueByKey(deps, { tenantId: t.tenantId, issueKey: issue.key }, webhook);
    const row = (await byKey(t, issue.key))!;
    expect(row).toMatchObject({ state: "needs_info", dorMissingFields: ["Contexto"] });
    expect(comments.map((c) => c.body)).toEqual([
      "Esta tarefa ainda não pode entrar na pipeline. Faltam os campos: Contexto.",
    ]);
    const transitions = await eventsOf(ctx, t, "issue.transitioned", row.id);
    expect(transitions.at(-1)).toMatchObject({ fromState: "ready", toState: "needs_info" });
  });

  it("continua incompleta: comenta de novo só quando a lista de campos muda (P9)", async () => {
    const t = await seedWorkflowTenant(ctx);
    await template(t, "feature", SECTIONS);
    const issue = jira(t, { description: describeWith(SECTIONS.slice(0, 1)) });
    await intakeIssueByKey(harness().deps, { tenantId: t.tenantId, issueKey: issue.key }, webhook);
    const same = harness();
    edit(t, issue, { summary: "Outro título" });
    await intakeIssueByKey(same.deps, { tenantId: t.tenantId, issueKey: issue.key }, webhook);
    expect(same.comments).toEqual([]);
    expect(same.sync.jobs).toEqual([]);
    const row = (await byKey(t, issue.key))!;
    expect(row.title).toBe("Outro título");
    expect(await eventsOf(ctx, t, "issue.dor_validated", row.id)).toHaveLength(1);

    const changed = harness();
    edit(t, issue, { description: describeWith(SECTIONS.slice(0, 2)) });
    await intakeIssueByKey(changed.deps, { tenantId: t.tenantId, issueKey: issue.key }, webhook);
    expect(changed.comments.map((c) => c.body)).toEqual([
      "Esta tarefa ainda não pode entrar na pipeline. Faltam os campos: Critérios de aceite.",
    ]);
    expect(await eventsOf(ctx, t, "issue.dor_validated", row.id)).toHaveLength(2);
  });

  it("depois de ready: a edição atualiza o espelho e a data, e o estado não muda", async () => {
    const t = await seedWorkflowTenant(ctx);
    await template(t, "feature", SECTIONS);
    const seeded = await seedWorkflowIssue(ctx, t, "spec_review", {
      issue: { externalSyncStatus: "synced", dorResult: "passed" },
    });
    const tracked = providers.fake!.state.issues.get(`${t.siteId}/${seeded.externalKey}`)!;
    const edited = edit(t, tracked, {
      description: "Sem seção nenhuma.",
      summary: "Mudou",
      priority: "Low",
    });
    const { deps, sync, comments } = harness();
    const result = await intakeIssueByKey(
      deps,
      { tenantId: t.tenantId, issueKey: seeded.externalKey },
      webhook,
    );
    expect(result).toEqual({ status: "ok", outcome: "updated" });
    const row = (await byKey(t, seeded.externalKey))!;
    expect(row).toMatchObject({
      state: "spec_review",
      title: "Mudou",
      priority: "Low",
      dorResult: "passed",
      externalSyncStatus: "synced",
    });
    expect(row.externalUpdatedAt?.getTime()).toBe(edited.updatedAt.getTime());
    expect(sync.jobs).toEqual([]);
    expect(comments).toEqual([]);
    expect(await eventsOf(ctx, t, "issue.dor_validated", row.id)).toEqual([]);
    expect(await eventsOf(ctx, t, "issue.transitioned", row.id)).toEqual([]);
  });

  // Correção da terceira revisão da 011: o `updated` do Jira muda também com a nossa sincronização (status e
  // labels), com o responsável e com comentários. Só a edição do conteúdo conta para o aviso da spec.
  it("status, labels e responsável mudam o updated do Jira, mas não a data da edição; o conteúdo muda", async () => {
    const t = await seedWorkflowTenant(ctx);
    await template(t, "feature", SECTIONS);
    const issue = jira(t);
    await intakeIssueByKey(harness().deps, { tenantId: t.tenantId, issueKey: issue.key }, webhook);
    const imported = (await byKey(t, issue.key))!;
    expect(imported.externalUpdatedAt).toEqual(issue.updatedAt);

    const synced = edit(t, issue, {
      status: { id: "10001", name: "Em andamento" },
      labels: ["issue-pilot", "ip:spec_review"],
      assignee: { accountId: `acc-${uuidv7()}`, displayName: "Outra", email: null },
    });
    expect(synced.updatedAt.getTime()).toBeGreaterThan(issue.updatedAt.getTime());
    for (const context of [webhook, { trigger: "api" as const, edited: false }]) {
      await intakeIssueByKey(
        harness().deps,
        { tenantId: t.tenantId, issueKey: issue.key },
        context,
      );
      expect((await byKey(t, issue.key))!.externalUpdatedAt).toEqual(issue.updatedAt);
    }

    for (const changes of [
      { summary: "Pagar com Pix" },
      { description: `${describeWith(SECTIONS)}\n\nMais um detalhe.` },
      { issueType: "Bug" },
      { priority: "Low" },
    ] satisfies Array<Partial<TrackerIssue>>) {
      const before = (await byKey(t, issue.key))!.externalUpdatedAt!;
      await new Promise((resolve) => setTimeout(resolve, 5));
      const edited = edit(
        t,
        providers.fake!.state.issues.get(`${t.siteId}/${issue.key}`)!,
        changes,
      );
      await intakeIssueByKey(
        harness().deps,
        { tenantId: t.tenantId, issueKey: issue.key },
        webhook,
      );
      const after = (await byKey(t, issue.key))!.externalUpdatedAt!;
      expect(after, JSON.stringify(changes)).toEqual(edited.updatedAt);
      expect(after.getTime(), JSON.stringify(changes)).toBeGreaterThan(before.getTime());
    }
  });

  it("tarefa gravada sem o hash do conteúdo: a primeira entrada usa a data do tracker; depois, só o conteúdo", async () => {
    const t = await seedWorkflowTenant(ctx);
    await template(t, "feature", SECTIONS);
    const seeded = await seedWorkflowIssue(ctx, t, "spec_review", {
      issue: { externalSyncStatus: "synced", dorResult: "passed" },
    });
    const tracked = providers.fake!.state.issues.get(`${t.siteId}/${seeded.externalKey}`)!;
    const key = { tenantId: t.tenantId, issueKey: seeded.externalKey };
    await intakeIssueByKey(harness().deps, key, webhook);
    expect((await byKey(t, seeded.externalKey))!.externalUpdatedAt).toEqual(tracked.updatedAt);

    await new Promise((resolve) => setTimeout(resolve, 5));
    edit(t, tracked, { labels: ["issue-pilot", "ip:spec_review"] });
    await intakeIssueByKey(harness().deps, key, webhook);
    expect((await byKey(t, seeded.externalKey))!.externalUpdatedAt).toEqual(tracked.updatedAt);
  });

  it("label removida: registra o evento, a tarefa continua na pipeline e é revalidada (P10)", async () => {
    const t = await seedWorkflowTenant(ctx);
    await template(t, "feature", SECTIONS);
    const issue = jira(t);
    await intakeIssueByKey(harness().deps, { tenantId: t.tenantId, issueKey: issue.key }, webhook);
    edit(t, issue, { labels: [], description: describeWith(SECTIONS.slice(0, 2)) });
    const { deps } = harness();
    await intakeIssueByKey(
      deps,
      { tenantId: t.tenantId, issueKey: issue.key },
      { ...webhook, optInLabelRemoved: true },
    );
    const row = (await byKey(t, issue.key))!;
    expect(row.state).toBe("needs_info");
    const [removed] = await eventsOf(ctx, t, "issue.opt_in_label_removed", row.id);
    expect(removed).toMatchObject({
      actorType: "webhook",
      actorId: "jira",
      payload: { state: "ready" },
    });
  });

  it("tipo trocado por um fora da tabela: o tipo gravado fica e a DoR segue com ele", async () => {
    const t = await seedWorkflowTenant(ctx);
    await template(t, "feature", SECTIONS);
    const issue = jira(t);
    await intakeIssueByKey(harness().deps, { tenantId: t.tenantId, issueKey: issue.key }, webhook);
    edit(t, issue, { issueType: "Epic", summary: "Virou épico" });
    const { deps } = harness();
    await intakeIssueByKey(deps, { tenantId: t.tenantId, issueKey: issue.key }, webhook);
    expect(await byKey(t, issue.key)).toMatchObject({
      issueType: "feature",
      title: "Virou épico",
      state: "ready",
    });
    expect(providers.fake!.state.comments.filter((c) => c.siteId === t.siteId)).toEqual([]);
  });

  it("responsável: vínculo por e-mail na primeira tarefa e, depois, pela conta", async () => {
    const t = await seedWorkflowTenant(ctx);
    await template(t, "feature", SECTIONS);
    const admin = await db.withTenant(t.tenantId, (tx) => identityRepo.findUserById(tx, t.userId));
    const account = { accountId: `acc-${uuidv7()}`, displayName: "Admin" };
    const first = jira(t, { assignee: { ...account, email: admin!.email.toUpperCase() } });
    const { deps } = harness();
    await intakeIssueByKey(deps, { tenantId: t.tenantId, issueKey: first.key }, webhook);
    expect((await byKey(t, first.key))!.assigneeUserId).toBe(t.userId);
    const linkedUser = await db.withTenant(t.tenantId, (tx) =>
      identityRepo.findUserById(tx, t.userId),
    );
    expect(linkedUser!.issueTrackerAccountId).toBe(account.accountId);
    const linked = await eventsOf(ctx, t, "user.issue_tracker_account_linked");
    expect(linked).toHaveLength(1);
    expect(linked[0]).toMatchObject({ actorType: "system", payload: { userId: t.userId } });
    expect(JSON.stringify(linked[0]!.payload)).not.toContain(admin!.email);

    // Segunda tarefa, agora sem o e-mail: acha pelo id da conta, sem novo evento.
    const second = jira(t, { assignee: { ...account, email: null } });
    await intakeIssueByKey(deps, { tenantId: t.tenantId, issueKey: second.key }, webhook);
    expect((await byKey(t, second.key))!.assigneeUserId).toBe(t.userId);
    expect(await eventsOf(ctx, t, "user.issue_tracker_account_linked")).toHaveLength(1);

    // Responsável sem usuário: entra sem responsável; tirar o responsável limpa o espelho.
    const third = jira(t, {
      assignee: { accountId: "acc-de-fora", displayName: "Fora", email: "fora@outro.test" },
    });
    await intakeIssueByKey(deps, { tenantId: t.tenantId, issueKey: third.key }, webhook);
    expect((await byKey(t, third.key))!.assigneeUserId).toBeNull();
    edit(t, first, { assignee: null });
    await intakeIssueByKey(deps, { tenantId: t.tenantId, issueKey: first.key }, webhook);
    expect((await byKey(t, first.key))!.assigneeUserId).toBeNull();
  });

  describe("contas vinculadas pelo próprio usuário (feature 016)", () => {
    const userOf = (t: WorkflowTenant, id = t.userId) =>
      db.withTenant(t.tenantId, (tx) => identityRepo.findUserById(tx, id));
    async function addUser(t: WorkflowTenant, name: string) {
      const id = uuidv7();
      await db.withTenant(t.tenantId, (tx) =>
        identityRepo.insertUser(tx, {
          id,
          tenantId: t.tenantId,
          workosUserId: `user_${id}`,
          email: `${name}-${id}@exemplo.com`,
          name,
        }),
      );
      return id;
    }
    const set = (t: WorkflowTenant, userId: string, accountId: string) =>
      db.withTenant(t.tenantId, (tx) =>
        identityRepo.setTrackerAccount(tx, userId, { accountId, accountName: "Nome" }),
      );
    const clear = (t: WorkflowTenant, userId: string, disableAutoLink: boolean) =>
      db.withTenant(t.tenantId, (tx) =>
        identityRepo.clearTrackerAccount(tx, userId, { disableAutoLink }),
      );
    const intake = (t: WorkflowTenant, key: string) =>
      intakeIssueByKey(harness().deps, { tenantId: t.tenantId, issueKey: key }, webhook);
    const account = (accountId: string, email: string | null = null) => ({
      accountId,
      displayName: "Ana no Jira",
      email,
    });

    async function ready() {
      const t = await seedWorkflowTenant(ctx);
      await template(t, "feature", SECTIONS);
      return t;
    }

    it("o vínculo por e-mail grava o nome; vínculo antigo sem nome é completado na leitura", async () => {
      const t = await ready();
      const email = (await userOf(t))!.email;
      await intake(t, jira(t, { assignee: account("acc-1", email) }).key);
      expect(await userOf(t)).toMatchObject({
        issueTrackerAccountId: "acc-1",
        issueTrackerAccountName: "Ana no Jira",
      });
      const [event] = await eventsOf(ctx, t, "user.issue_tracker_account_linked");
      expect(event!.payload).toEqual({ userId: t.userId, provider: "jira" });

      await db.withTenant(t.tenantId, (tx) =>
        identityRepo.updateUser(tx, t.userId, { issueTrackerAccountName: null }),
      );
      await intake(t, jira(t, { assignee: account("acc-1") }).key);
      expect((await userOf(t))!.issueTrackerAccountName).toBe("Ana no Jira");
    });

    it("quem desvinculou não é vinculado de novo pelo e-mail; quem foi reativado, sim", async () => {
      const t = await ready();
      const email = (await userOf(t))!.email;
      await clear(t, t.userId, true);
      const first = jira(t, { assignee: account("acc-1", email) });
      await intake(t, first.key);
      expect((await userOf(t))!.issueTrackerAccountId).toBeNull();
      expect((await byKey(t, first.key))!.assigneeUserId).toBeNull();
      expect(await eventsOf(ctx, t, "user.issue_tracker_account_linked")).toEqual([]);

      const other = await ready();
      await clear(other, other.userId, false);
      const second = jira(other, {
        assignee: account("acc-1", (await userOf(other))!.email),
      });
      await intake(other, second.key);
      expect((await byKey(other, second.key))!.assigneeUserId).toBe(other.userId);
    });

    it("desvincular ou trocar mantém o responsável enquanto a conta no Jira for a mesma", async () => {
      const t = await ready();
      await set(t, t.userId, "acc-1");
      const issue = jira(t, { assignee: account("acc-1") });
      await intake(t, issue.key);
      expect(await byKey(t, issue.key)).toMatchObject({
        assigneeUserId: t.userId,
        externalAssigneeId: "acc-1",
      });
      const read = async (changes: Partial<TrackerIssue>) => {
        edit(t, issue, changes);
        await intake(t, issue.key);
        return (await byKey(t, issue.key))!.assigneeUserId;
      };

      await clear(t, t.userId, true);
      expect(await read({ summary: "Outro título" })).toBe(t.userId);
      await set(t, t.userId, "acc-2");
      expect(await read({ summary: "Mais um título" })).toBe(t.userId);
      // Outra pessoa vincula aquela conta: a tarefa é dela.
      const bia = await addUser(t, "bia");
      await set(t, bia, "acc-1");
      expect(await read({ summary: "Ainda outro" })).toBe(bia);
      // O responsável mudou no Jira para alguém sem vínculo: ninguém.
      expect(await read({ assignee: account("acc-9") })).toBeNull();
      expect(await read({ assignee: null })).toBeNull();
      expect((await byKey(t, issue.key))!.externalAssigneeId).toBeNull();
    });

    it("conta vinculada por outra pessoa durante a entrada: a tarefa entra, com o dono da conta", async () => {
      const t = await ready();
      const email = (await userOf(t))!.email;
      const bia = await addUser(t, "bia");
      const issue = jira(t, { assignee: account("acc-1", email) });
      let running: Promise<unknown> | undefined;
      await db.withTenant(t.tenantId, async (tx) => {
        await identityRepo.setTrackerAccount(tx, bia, { accountId: "acc-1", accountName: "Bia" });
        // Ainda sem commit: a entrada não vê o vínculo de Bia e tenta o de Ana, pelo e-mail.
        running = intake(t, issue.key);
        await new Promise((resolve) => setTimeout(resolve, 300));
      });
      await running;
      expect((await byKey(t, issue.key))!.assigneeUserId).toBe(bia);
      expect((await userOf(t))!.issueTrackerAccountId).toBeNull();
      expect(await eventsOf(ctx, t, "issue.imported")).toHaveLength(1);
      expect(await eventsOf(ctx, t, "user.issue_tracker_account_linked")).toEqual([]);
    });
  });

  it("consulta (não edição) não tira de needs_info a tarefa cuja DoR já passava", async () => {
    const t = await seedWorkflowTenant(ctx);
    await template(t, "feature", SECTIONS);
    // Em needs_info por outro motivo (mudança de escopo, feature 012).
    const seeded = await seedWorkflowIssue(ctx, t, "needs_info", {
      issue: { dorResult: "passed", externalSyncStatus: "synced" },
    });
    const tracked = providers.fake!.state.issues.get(`${t.siteId}/${seeded.externalKey}`)!;
    edit(t, tracked, { description: describeWith(SECTIONS) });
    const { deps } = harness();
    await intakeIssueByKey(
      deps,
      { tenantId: t.tenantId, issueKey: seeded.externalKey },
      { trigger: "list", edited: false },
    );
    expect((await byKey(t, seeded.externalKey))!.state).toBe("needs_info");
    await intakeIssueByKey(deps, { tenantId: t.tenantId, issueKey: seeded.externalKey }, webhook);
    expect((await byKey(t, seeded.externalKey))!.state).toBe("ready");
  });

  it("mudança de escopo pendente: a edição que faz a DoR passar a resolve no tracker (feature 012)", async () => {
    const t = await seedWorkflowTenant(ctx);
    await template(t, "feature", SECTIONS);
    const seeded = await seedWorkflowIssue(ctx, t, "needs_info", {
      issue: { dorResult: "passed", externalSyncStatus: "synced" },
    });
    const pending = await seedScopeChange(t, seeded.id);
    const tracked = providers.fake!.state.issues.get(`${t.siteId}/${seeded.externalKey}`)!;
    // Edição que deixa a DoR falhando: a tarefa fica em needs_info e a mudança continua pendente.
    edit(t, tracked, { description: describeWith(SECTIONS.slice(0, 2)) });
    const { deps } = harness();
    await intakeIssueByKey(deps, { tenantId: t.tenantId, issueKey: seeded.externalKey }, webhook);
    expect((await byKey(t, seeded.externalKey))!.state).toBe("needs_info");
    expect(await scopeChangeStatus(t, pending)).toBe("pending");
    expect(await eventsOf(ctx, t, "scope_change.decided", seeded.id)).toEqual([]);
    // O PO ajusta a tarefa e a DoR passa: volta a ready e a mudança fica resolvida, na mesma transação.
    edit(t, tracked, { description: describeWith(SECTIONS) });
    await intakeIssueByKey(deps, { tenantId: t.tenantId, issueKey: seeded.externalKey }, webhook);
    expect((await byKey(t, seeded.externalKey))!.state).toBe("ready");
    expect(await scopeChangeStatus(t, pending)).toBe("resolved_in_tracker");
    const [event] = await eventsOf(ctx, t, "scope_change.decided", seeded.id);
    expect(event).toMatchObject({
      actorType: "system",
      actorId: "worker:issue.intake",
      payload: { scopeChangeId: pending, status: "resolved_in_tracker", hasNote: false },
    });
    expect(Object.keys(event!.payload as object).sort()).toEqual(
      ["feedbackId", "hasNote", "scopeChangeId", "status"].sort(),
    );
    // Outra edição depois disso não grava nada de novo.
    edit(t, tracked, { description: describeWith(SECTIONS), summary: "Outro título" });
    await intakeIssueByKey(deps, { tenantId: t.tenantId, issueKey: seeded.externalKey }, webhook);
    expect(await eventsOf(ctx, t, "scope_change.decided", seeded.id)).toHaveLength(1);
  });

  it("needs_info → ready sem mudança de escopo pendente: nenhum scope_change.decided", async () => {
    const t = await seedWorkflowTenant(ctx);
    await template(t, "feature", SECTIONS);
    const issue = jira(t, { description: describeWith(SECTIONS.slice(0, 2)) });
    const { deps } = harness();
    await intakeIssueByKey(deps, { tenantId: t.tenantId, issueKey: issue.key }, webhook);
    edit(t, issue, { description: describeWith(SECTIONS) });
    await intakeIssueByKey(deps, { tenantId: t.tenantId, issueKey: issue.key }, webhook);
    const row = (await byKey(t, issue.key))!;
    expect(row.state).toBe("ready");
    expect(await eventsOf(ctx, t, "scope_change.decided", row.id)).toEqual([]);
  });

  it("transição pedida durante a entrada espera a trava da linha e perde (o estado lido mudou)", async () => {
    const t = await seedWorkflowTenant(ctx);
    await template(t, "feature", SECTIONS);
    const issue = jira(t, { description: describeWith(SECTIONS.slice(0, 2)) });
    await intakeIssueByKey(harness().deps, { tenantId: t.tenantId, issueKey: issue.key }, webhook);
    edit(t, issue, { description: describeWith(SECTIONS) });
    const { deps, sync } = harness();
    let competing: Promise<unknown> | undefined;
    let finishedDuringIntake: boolean | undefined;
    // Entre a leitura e a gravação, outra transação tenta tirar a tarefa de needs_info.
    await intakeIssueByKey(
      {
        ...deps,
        beforeApply: async (issueId) => {
          competing = db.withTenant(t.tenantId, async (tx) => {
            const current = (await issuesRepo.findById(tx, issueId))!;
            return issuesRepo.applyTransition(tx, {
              issue: current,
              to: "spec_review",
              effects: {},
              actor: { actorType: "system", actorId: "teste" },
              payload: {},
            });
          });
          finishedDuringIntake = await settlesWithin(competing);
        },
      },
      { tenantId: t.tenantId, issueKey: issue.key },
      webhook,
    );
    expect(finishedDuringIntake).toBe(false);
    // A outra leu needs_info antes do commit da entrada; depois dele, o UPDATE condicional não casa.
    expect(await competing).toBeNull();
    const row = (await byKey(t, issue.key))!;
    expect(row).toMatchObject({ state: "ready", dorResult: "passed" });
    expect(sync.jobs).toEqual([{ tenantId: t.tenantId, issueId: row.id }]);
    expect(sync.restarted).toEqual([row.id]);
    expect(await eventsOf(ctx, t, "issue.dor_validated", row.id)).toHaveLength(2);
    expect(await eventsOf(ctx, t, "issue.transitioned", row.id)).toHaveLength(1);
  });

  it("duas entradas da mesma tarefa ao mesmo tempo: uma espera a outra, e o comentário sai uma vez só", async () => {
    const t = await seedWorkflowTenant(ctx);
    await template(t, "feature", SECTIONS);
    const issue = jira(t, { description: describeWith(SECTIONS.slice(0, 1)) });
    await intakeIssueByKey(harness().deps, { tenantId: t.tenantId, issueKey: issue.key }, webhook);
    // O PO completa uma seção e logo depois muda a prioridade: duas entregas, que releem o mesmo Jira.
    edit(t, issue, { description: describeWith(SECTIONS.slice(0, 2)), priority: "Low" });
    const { deps, comments } = harness();
    const data = { tenantId: t.tenantId, issueKey: issue.key };
    let second: Promise<unknown> | undefined;
    let secondFinishedFirst: boolean | undefined;
    await intakeIssueByKey(
      {
        ...deps,
        beforeApply: async () => {
          second = intakeIssueByKey(deps, data, webhook);
          secondFinishedFirst = await settlesWithin(second);
        },
      },
      data,
      webhook,
    );
    await second;
    expect(secondFinishedFirst).toBe(false);
    expect(comments.map((c) => c.body)).toEqual([
      "Esta tarefa ainda não pode entrar na pipeline. Faltam os campos: Critérios de aceite.",
    ]);
    const row = (await byKey(t, issue.key))!;
    expect(row).toMatchObject({ state: "needs_info", priority: "Low" });
    // A importação e a mudança da lista de campos; a segunda entrada não repete nenhum dos dois.
    expect(await eventsOf(ctx, t, "issue.dor_validated", row.id)).toHaveLength(2);
    expect(await eventsOf(ctx, t, "issue.comment_requested", row.id)).toHaveLength(2);
  });

  it("comentário enfileirado sem o issue.comment_requested gravado: o job é retirado", async () => {
    const t = await seedWorkflowTenant(ctx);
    await template(t, "feature", SECTIONS);
    const issue = jira(t, { description: describeWith(SECTIONS.slice(0, 2)) });
    const { deps, comments, cancelled } = harness();
    const errors: string[] = [];
    // O banco falha só depois que o job do comentário entrou na fila (a gravação do evento).
    let enqueued = false;
    const failingDb = Object.create(db) as typeof db;
    failingDb.withTenant = ((tenantId: string, fn: never) =>
      enqueued
        ? Promise.reject(new Error("banco fora"))
        : db.withTenant(tenantId, fn)) as typeof db.withTenant;
    const result = await intakeIssueByKey(
      {
        ...deps,
        db: failingDb,
        enqueueIssueComment: async (job) => {
          await deps.enqueueIssueComment(job);
          enqueued = true;
        },
        onError: (what) => errors.push(what),
      },
      { tenantId: t.tenantId, issueKey: issue.key },
      webhook,
    );
    expect(result).toEqual({ status: "ok", outcome: "imported" });
    expect(comments).toHaveLength(1);
    expect(cancelled).toEqual(comments);
    expect(errors).toEqual(["comment"]);
  });

  it("label removida: um evento por entrega, mesmo com a entrega processada de novo", async () => {
    const t = await seedWorkflowTenant(ctx);
    await template(t, "feature", SECTIONS);
    const issue = jira(t);
    await intakeIssueByKey(harness().deps, { tenantId: t.tenantId, issueKey: issue.key }, webhook);
    edit(t, issue, { labels: [] });
    const data = { tenantId: t.tenantId, issueKey: issue.key };
    const removed = (deliveryId: string) => ({
      ...webhook,
      optInLabelRemoved: true,
      deliveryId,
    });
    const [first, other] = [uuidv7(), uuidv7()];
    await intakeIssueByKey(harness().deps, data, removed(first));
    await intakeIssueByKey(harness().deps, data, removed(first));
    const row = (await byKey(t, issue.key))!;
    const events = await eventsOf(ctx, t, "issue.opt_in_label_removed", row.id);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ payload: { state: "ready", deliveryId: first } });
    // Outra entrega (a label voltou e saiu de novo) grava outro.
    await intakeIssueByKey(harness().deps, data, removed(other));
    expect(await eventsOf(ctx, t, "issue.opt_in_label_removed", row.id)).toHaveLength(2);
  });

  it("Jira fora do ar, credencial revogada ou sem integração: tracker_unavailable, sem gravar", async () => {
    for (const scenario of ["unavailable", "revoked", null]) {
      const t = await seedWorkflowTenant(ctx, scenario);
      const { deps } = harness();
      const result = await intakeIssueByKey(
        deps,
        { tenantId: t.tenantId, issueKey: "PAG-1" },
        { trigger: "api", edited: false },
      );
      expect(result, String(scenario)).toEqual({ status: "tracker_unavailable" });
      expect(await byKey(t, "PAG-1")).toBeNull();
    }
  });

  it("tarefa que não existe no Jira: not_found", async () => {
    const t = await seedWorkflowTenant(ctx);
    const result = await intakeIssueByKey(
      harness().deps,
      { tenantId: t.tenantId, issueKey: "PAG-999999" },
      { trigger: "api", edited: false },
    );
    expect(result).toEqual({ status: "not_found" });
  });
});

describe("job issue.intake", () => {
  it("revalida pela chave e devolve o resultado; dados inválidos são recusados sem tocar em nada", async () => {
    const t = await seedWorkflowTenant(ctx);
    await template(t, "feature", SECTIONS);
    const issue = jira(t);
    const { deps } = harness();
    expect(await processIssueIntake(deps, { tenantId: t.tenantId, issueKey: issue.key })).toEqual({
      status: "ok",
    });
    expect((await byKey(t, issue.key))!.state).toBe("ready");
    const [validated] = await eventsOf(ctx, t, "issue.dor_validated");
    expect(validated!.payload).toMatchObject({ trigger: "api" });
    for (const data of [
      null,
      {},
      { tenantId: "x", issueKey: issue.key },
      { tenantId: t.tenantId, issueKey: "pag 1" },
    ]) {
      expect(await processIssueIntake(deps, data as never)).toEqual({ status: "not_found" });
    }
  });
});

describe("job issues.intake.assigned (o /issue-pilot:list)", () => {
  async function setup() {
    const t = await seedWorkflowTenant(ctx);
    await template(t, "feature", SECTIONS);
    const accountId = `acc-${uuidv7()}`;
    return { t, accountId, mine: { accountId, displayName: "Admin", email: null } };
  }
  const link = (t: WorkflowTenant, accountId: string) =>
    db.withTenant(t.tenantId, (tx) =>
      identityRepo.updateUser(tx, t.userId, { issueTrackerAccountId: accountId }),
    );

  it("sem conta vinculada: account_not_linked, sem chamar o Jira", async () => {
    const { t, mine } = await setup();
    const issue = jira(t, { assignee: mine });
    const result = await processAssignedIntake(harness().deps, {
      tenantId: t.tenantId,
      userId: t.userId,
    });
    expect(result).toEqual({ status: "account_not_linked" });
    expect(await byKey(t, issue.key)).toBeNull();
  });

  it("conta informada pelo Admin: importa as tarefas dela com a label, nos projetos mapeados", async () => {
    const { t, accountId, mine } = await setup();
    const complete = jira(t, { assignee: mine });
    const incomplete = jira(t, { assignee: mine, description: "" });
    const noLabel = jira(t, { assignee: mine, labels: [] });
    const unmappedProject = jira(t, { assignee: mine, key: `FIN-${seq + 1}` });
    const fromOther = jira(t, {
      assignee: { accountId: "acc-de-outro", displayName: "Outro", email: null },
    });
    await link(t, accountId);
    const { deps, comments } = harness();
    const result = await processAssignedIntake(deps, { tenantId: t.tenantId, userId: t.userId });
    expect(result).toEqual({ status: "ok" });
    expect(await byKey(t, complete.key)).toMatchObject({
      state: "ready",
      assigneeUserId: t.userId,
    });
    expect(await byKey(t, incomplete.key)).toMatchObject({
      state: "needs_info",
      assigneeUserId: t.userId,
    });
    for (const other of [noLabel, unmappedProject, fromOther]) {
      expect(await byKey(t, other.key), other.key).toBeNull();
    }
    expect(comments).toHaveLength(1);
    const [validated] = await eventsOf(ctx, t, "issue.dor_validated");
    expect(validated!.payload).toMatchObject({ trigger: "list" });
  });

  it("revalida as tarefas do dev em needs_info/ready e não repete nada na segunda chamada", async () => {
    const { t, accountId, mine } = await setup();
    const issue = jira(t, { assignee: mine, description: describeWith(SECTIONS.slice(0, 2)) });
    await link(t, accountId);
    const first = harness();
    await processAssignedIntake(first.deps, { tenantId: t.tenantId, userId: t.userId });
    expect((await byKey(t, issue.key))!.state).toBe("needs_info");
    const again = harness();
    await processAssignedIntake(again.deps, { tenantId: t.tenantId, userId: t.userId });
    expect(again.comments).toEqual([]);
    expect(again.sync.jobs).toEqual([]);

    edit(t, issue, { description: describeWith(SECTIONS) });
    const third = harness();
    await processAssignedIntake(third.deps, { tenantId: t.tenantId, userId: t.userId });
    expect((await byKey(t, issue.key))!.state).toBe("ready");
  });

  it("o list depois da sincronização não conta como edição; a edição do conteúdo conta (feature 011)", async () => {
    const { t, accountId, mine } = await setup();
    const issue = jira(t, { assignee: mine });
    await link(t, accountId);
    await processAssignedIntake(harness().deps, { tenantId: t.tenantId, userId: t.userId });
    expect((await byKey(t, issue.key))!.externalUpdatedAt).toEqual(issue.updatedAt);

    // O que a nossa sincronização faz no Jira depois do save_spec: status e labels (o updated muda).
    const synced = edit(t, issue, {
      status: { id: "10001", name: "Em andamento" },
      labels: ["issue-pilot", "ip:spec_review"],
    });
    await processAssignedIntake(harness().deps, { tenantId: t.tenantId, userId: t.userId });
    expect((await byKey(t, issue.key))!.externalUpdatedAt).toEqual(issue.updatedAt);

    await new Promise((resolve) => setTimeout(resolve, 5));
    const edited = edit(t, synced, { summary: "Pagar com Pix e boleto" });
    await processAssignedIntake(harness().deps, { tenantId: t.tenantId, userId: t.userId });
    expect((await byKey(t, issue.key))!.externalUpdatedAt).toEqual(edited.updatedAt);
  });

  it("tarefa do dev que perdeu a label no Jira ainda é revalidada (não vem na busca)", async () => {
    const { t, accountId, mine } = await setup();
    const issue = jira(t, { assignee: mine, description: describeWith(SECTIONS.slice(0, 2)) });
    await link(t, accountId);
    await processAssignedIntake(harness().deps, { tenantId: t.tenantId, userId: t.userId });
    edit(t, issue, { labels: [], description: describeWith(SECTIONS) });
    await processAssignedIntake(harness().deps, { tenantId: t.tenantId, userId: t.userId });
    expect((await byKey(t, issue.key))!.state).toBe("ready");
  });

  it("Jira fora do ar ou sem integração: tracker_unavailable; sem projeto mapeado: ok", async () => {
    for (const scenario of ["unavailable", null]) {
      const t = await seedWorkflowTenant(ctx, scenario);
      await db.withTenant(t.tenantId, (tx) =>
        identityRepo.updateUser(tx, t.userId, { issueTrackerAccountId: "acc-1" }),
      );
      expect(
        await processAssignedIntake(harness().deps, { tenantId: t.tenantId, userId: t.userId }),
        String(scenario),
      ).toEqual({ status: "tracker_unavailable" });
    }
    const t = await seedWorkflowTenant(ctx);
    await db.withTenant(t.tenantId, async (tx) => {
      await identityRepo.updateUser(tx, t.userId, { issueTrackerAccountId: "acc-1" });
      await projectsRepo.updateProject(tx, t.projectId, { issueTrackerProjectKey: null });
    });
    expect(
      await processAssignedIntake(harness().deps, { tenantId: t.tenantId, userId: t.userId }),
    ).toEqual({ status: "ok" });
  });

  it("dados inválidos ou usuário de outro tenant: account_not_linked, sem tocar em nada", async () => {
    const { t } = await setup();
    const other = await seedWorkflowTenant(ctx);
    const { deps } = harness();
    for (const data of [
      null,
      {},
      { tenantId: t.tenantId, userId: "x" },
      { tenantId: t.tenantId, userId: other.userId },
    ]) {
      expect(await processAssignedIntake(deps, data as never)).toEqual({
        status: "account_not_linked",
      });
    }
  });
});

describe("eventos fora do tenant", () => {
  it("nada da entrada de um tenant aparece em outro", async () => {
    const [acme, globex] = [await seedWorkflowTenant(ctx), await seedWorkflowTenant(ctx)];
    await template(acme, "feature", SECTIONS);
    const issue = jira(acme);
    await intakeIssueByKey(
      harness().deps,
      { tenantId: acme.tenantId, issueKey: issue.key },
      webhook,
    );
    expect(await byKey(globex, issue.key)).toBeNull();
    expect(
      await db.withTenant(globex.tenantId, (tx) =>
        eventsRepo.listEventsByType(tx, "issue.imported"),
      ),
    ).toEqual([]);
  });
});
