// Preparação comum dos testes da feature 011 (contexto, conflito, versões da spec e checkpoint 1).
// O worker é simulado (`FakeWorkflowQueue`): o teste diz o que ele leu no Jira e o veredito da IA.
import type { RuleConflict, Spec } from "@issue-pilot/contracts";
import type { IssueInsert, IssueRow } from "@issue-pilot/db";
import { FAKE_GITHUB_REPOSITORIES } from "@issue-pilot/integrations";
import { expect } from "vitest";
import {
  call,
  findIssue,
  oauthCallback,
  seedIssue,
  seedTenant,
  startOAuth,
  type SeededTenant,
  type TestApp,
} from "./helpers.js";

export const DESCRIPTION = [
  "## Contexto\n\nO cliente quer pagar com Pix.",
  "## Critérios de aceite\n\n- Gera o QR Code.\n- Libera o pedido.",
].join("\n\n");

const SECTIONS = ["Contexto", "Regras aplicáveis", "Design técnico", "Plano", "Histórico"];

/** `spec.md` com as cinco seções obrigatórias; `extra` muda o texto (outra versão). */
export const contentMd = (extra = "") =>
  ["# Spec", ...SECTIONS.map((title) => `## ${title}\n\nTexto de ${title}.`), extra].join("\n\n");

export async function ok<T>(
  promise: Promise<{ status: number; body: T }>,
  status = 200,
): Promise<T> {
  const res = await promise;
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  return res.body;
}

export interface SpecFixture {
  tenant: SeededTenant;
  repositoryId: string;
  projectId: string;
  /** Token do Developer com papel no tenant inteiro. */
  dev: string;
  admin: string;
  ruleVersionId: string;
  ruleTitle: string;
}

/** Zera o que o "worker" recebeu e respondeu (para o `beforeEach`). */
export function resetQueue(t: TestApp): void {
  const queue = t.workflowQueue;
  queue.issueContexts.length = 0;
  queue.conflictChecks.length = 0;
  queue.syncJobs.length = 0;
  queue.issueContextResult = { status: "ok", description: DESCRIPTION, comments: [] };
  queue.conflictResult = { status: "ok", conflicts: [] };
  queue.onConflictCheck = undefined;
}

export async function linkRepository(
  t: TestApp,
  tenant: SeededTenant,
  project: string,
  fullName: string,
): Promise<string> {
  const externalId = FAKE_GITHUB_REPOSITORIES.find((r) => r.fullName === fullName)!.id;
  const repo = await ok(
    call<{ id: string }>(t.baseUrl, "POST", `/projects/${tenant.projects[project]}/repositories`, {
      token: tenant.users.admin!.token,
      body: { externalId },
    }),
    201,
  );
  return repo.id;
}

export const createRule = (
  t: TestApp,
  tenant: SeededTenant,
  title: string,
  severity: "blocker" | "warning" | "info",
  description = "Descrição.",
) =>
  ok(
    call<{ id: string; currentVersionId: string }>(t.baseUrl, "POST", "/rules", {
      token: tenant.users.admin!.token,
      body: {
        title,
        description,
        category: "compliance",
        severity,
        scopeType: "tenant",
        scopeId: null,
      },
    }),
    201,
  );

/** Tenant sem pendências bloqueantes, com `acme/payments` vinculado a Pagamentos e uma regra blocker. */
export async function healthyTenant(t: TestApp): Promise<SpecFixture> {
  const tenant = await seedTenant(t.db, {
    name: "Acme",
    projects: ["Pagamentos", "CRM"],
    users: {
      admin: { roles: [{ roleKey: "tenant_admin" }] },
      dev: { roles: [{ roleKey: "developer" }] },
      devCrm: { roles: [{ roleKey: "developer", project: "CRM" }] },
      // Feature 012: quem pede e quem decide overrides e mudanças de escopo.
      dev2: { roles: [{ roleKey: "developer" }] },
      lead: { roles: [{ roleKey: "tech_lead" }] },
      leadCrm: { roles: [{ roleKey: "tech_lead", project: "CRM" }] },
      po: { roles: [{ roleKey: "po" }] },
      auditor: { roles: [{ roleKey: "auditor" }] },
    },
  });
  const admin = tenant.users.admin!.token;
  for (const provider of ["jira", "github"] as const) {
    const started = await startOAuth(t.baseUrl, admin, provider);
    const back = await oauthCallback(
      t.baseUrl,
      provider,
      Object.fromEntries(started.url.searchParams),
      started.cookie,
    );
    expect(back.status).toBe(302);
  }
  const repositoryId = await linkRepository(t, tenant, "Pagamentos", "acme/payments");
  await ok(
    call(t.baseUrl, "PUT", `/projects/${tenant.projects.Pagamentos}/profile`, {
      token: admin,
      body: {
        stack: "Node 22",
        testCommand: "pnpm test",
        lintCommand: "pnpm lint",
        typecheckCommand: "pnpm typecheck",
        buildCommand: "pnpm build",
        branchConvention: "feat/{issueKey}",
        commitConvention: "Conventional Commits",
        prConvention: "Título no imperativo",
      },
    }),
  );
  const ruleTitle = "Nunca registrar dados pessoais em logs";
  const rule = await createRule(t, tenant, ruleTitle, "blocker");
  await ok(
    call(t.baseUrl, "POST", "/issue-templates", {
      token: admin,
      body: {
        issueType: "feature",
        fields: [
          { key: "ctx", label: "Contexto", required: true, help: null, example: null },
          { key: "ac", label: "Critérios de aceite", required: true, help: null, example: null },
          { key: "rn", label: "Regras de negócio", required: false, help: null, example: null },
        ],
      },
    }),
    201,
  );
  return {
    tenant,
    repositoryId,
    projectId: tenant.projects.Pagamentos!,
    dev: tenant.users.dev!.token,
    admin,
    ruleVersionId: rule.currentVersionId,
    ruleTitle,
  };
}

export const task = (code: string, covers: string[], description = `Tarefa ${code}`) => ({
  code,
  action: "add" as const,
  description,
  coversAcceptanceCriteria: covers,
  expectedTests: `Teste de ${code}.`,
});

/** Corpo de `POST /issues/{key}/spec/versions` (v1 válida); `overrides` troca campos. */
export const versionBody = (f: SpecFixture, overrides: Record<string, unknown> = {}) => ({
  repositoryId: f.repositoryId,
  baseVersion: 0,
  contentMd: contentMd(),
  planJson: { notes: "plano" },
  acceptanceCriteria: [
    { code: "AC-1", text: "Gera o QR Code." },
    { code: "AC-2", text: "Libera o pedido." },
  ],
  sources: {
    ruleVersionIds: [f.ruleVersionId],
    documentVersionIds: [] as string[],
    claudeMdCommitSha: "abc123",
  },
  planTasks: [task("T-1", ["AC-1"]), task("T-2", ["AC-2"])] as Array<Record<string, unknown>>,
  ...overrides,
});

export type SaveResponse = Spec & {
  code?: string;
  message?: string;
  conflicts?: RuleConflict[];
  details?: Array<{ field: string; message: string }>;
};

export const save = (
  t: TestApp,
  f: SpecFixture,
  key: string,
  body: Record<string, unknown>,
  options: { token?: string; headers?: Record<string, string> } = {},
) =>
  call<SaveResponse>(t.baseUrl, "POST", `/issues/${key}/spec/versions`, {
    token: options.token ?? f.dev,
    body,
    headers: options.headers,
  });

export const conflictOf = (f: SpecFixture, severity: RuleConflict["severity"] = "blocker") => ({
  ruleVersionId: f.ruleVersionId,
  ruleTitle: f.ruleTitle,
  ruleVersion: 1,
  severity,
  explanation: "A spec prevê registrar o CPF nos logs.",
});

/** O achado do worker como a API o devolve (feature 012: `source` e `document` em todo conflito). */
export const apiConflict = (finding: ReturnType<typeof conflictOf>): RuleConflict => ({
  source: "rule",
  document: null,
  ...finding,
});

/** Tarefa em `spec_generating` (vinda de `ready`), pronta para o `save_spec`. */
export const generating = (t: TestApp, f: SpecFixture, extra: Partial<IssueInsert> = {}) =>
  seedIssue(t.db, f.tenant, "Pagamentos", "spec_generating", { previousState: "ready", ...extra });

/** `/issue-pilot:spec` de novo: a tarefa volta a `spec_generating` pela rota genérica. */
export const regenerate = (t: TestApp, f: SpecFixture, key: string) =>
  ok(
    call(t.baseUrl, "POST", `/issues/${key}/transitions`, {
      token: f.dev,
      body: { to: "spec_generating" },
    }),
  );

/** Tarefa em `spec_review` com `versions` versões salvas pela API. */
export async function reviewed(t: TestApp, f: SpecFixture, versions = 1): Promise<IssueRow> {
  const issue = await generating(t, f);
  await ok(save(t, f, issue.externalKey, versionBody(f)), 201);
  for (let base = 1; base < versions; base += 1) {
    await regenerate(t, f, issue.externalKey);
    await ok(
      save(
        t,
        f,
        issue.externalKey,
        versionBody(f, {
          baseVersion: base,
          contentMd: contentMd(`v${base + 1}`),
          planTasks: [],
        }),
      ),
      201,
    );
  }
  return (await findIssue(t.db, f.tenant.id, issue.id))!;
}
