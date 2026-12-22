// Isolamento multi-tenant no banco (RF-001; specs/constitution.md §4 e §5).
// Roda contra Postgres real com os papéis reais: app_user (aplicação), platform_admin (via SET ROLE)
// e migrator (dono das tabelas). Cada execução cria tenants novos (slugs aleatórios).
import { randomUUID } from "node:crypto";
import postgres, { type Sql, type TransactionSql } from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Variável ${name} não definida (veja .env.example).`);
  return value;
}

const app = postgres(requiredEnv("DATABASE_URL"), { max: 1, onnotice: () => {} });
const migrator = postgres(requiredEnv("DATABASE_MIGRATOR_URL"), { max: 1, onnotice: () => {} });

afterAll(async () => {
  await Promise.all([app.end(), migrator.end()]);
});

type Fixture = {
  tenantId: string;
  orgId: string;
  userId: string;
  workosUserId: string;
  roleId: string;
  projectId: string;
  assignmentId: string;
  invitationId: string;
  companyProfileId: string;
  projectProfileId: string;
  templateId: string;
  repositoryId: string;
  repositoryProfileId: string;
  ruleId: string;
  ruleVersionId: string;
  findingId: string;
  aiUsageId: string;
  documentId: string;
  documentVersionId: string;
  chunkId: string;
  cliTokenId: string;
  issueId: string;
  specId: string;
  specVersionId: string;
  planTaskId: string;
  feedbackId: string;
  overrideId: string;
  scopeChangeId: string;
  gateRunId: string;
  pullRequestId: string;
  eventId: string;
};

/** Transação como app_user com app.tenant_id definido (o que withTenant faz). */
function asTenant<T>(
  sql: Sql,
  tenantId: string,
  fn: (tx: TransactionSql) => Promise<T>,
): Promise<T> {
  return sql.begin(async (tx) => {
    await tx`select set_config('app.tenant_id', ${tenantId}, true)`;
    return fn(tx);
  }) as Promise<T>;
}

async function seedTenant(label: string): Promise<Fixture> {
  const suffix = randomUUID().slice(0, 8);
  const f = {
    tenantId: randomUUID(),
    orgId: `org_${label}_${suffix}`,
    userId: randomUUID(),
    workosUserId: `user_${label}_${suffix}`,
    roleId: randomUUID(),
    projectId: randomUUID(),
    assignmentId: randomUUID(),
    invitationId: randomUUID(),
    companyProfileId: randomUUID(),
    projectProfileId: randomUUID(),
    templateId: randomUUID(),
    repositoryId: randomUUID(),
    repositoryProfileId: randomUUID(),
    ruleId: randomUUID(),
    ruleVersionId: randomUUID(),
    findingId: randomUUID(),
    aiUsageId: randomUUID(),
    documentId: randomUUID(),
    documentVersionId: randomUUID(),
    chunkId: randomUUID(),
    cliTokenId: randomUUID(),
    issueId: randomUUID(),
    specId: randomUUID(),
    specVersionId: randomUUID(),
    planTaskId: randomUUID(),
    feedbackId: randomUUID(),
    overrideId: randomUUID(),
    scopeChangeId: randomUUID(),
    gateRunId: randomUUID(),
    pullRequestId: randomUUID(),
    eventId: "",
  };
  await app.begin(async (tx) => {
    await tx`set local role platform_admin`;
    await tx`
      insert into tenants (id, name, slug, workos_organization_id)
      values (${f.tenantId}, ${label}, ${`${label}-${suffix}`}, ${f.orgId})`;
  });
  await asTenant(app, f.tenantId, async (tx) => {
    await tx`
      insert into users (id, tenant_id, workos_user_id, email, name)
      values (${f.userId}, ${f.tenantId}, ${f.workosUserId}, ${`admin@${label}.com`}, ${`Admin ${label}`})`;
    await tx`
      insert into roles (id, tenant_id, key, name, permissions, is_system)
      values (${f.roleId}, ${f.tenantId}, 'tenant_admin', 'Tenant Admin', ${["users.manage"]}, true)`;
    await tx`
      insert into projects (id, tenant_id, name) values (${f.projectId}, ${f.tenantId}, 'Pagamentos')`;
    await tx`
      insert into role_assignments (id, tenant_id, user_id, role_id, project_id, created_by)
      values (${f.assignmentId}, ${f.tenantId}, ${f.userId}, ${f.roleId}, ${f.projectId}, ${f.userId})`;
    await tx`
      insert into invitations (id, tenant_id, email, roles, status, invited_by, expires_at)
      values (${f.invitationId}, ${f.tenantId}, ${`ana@${label}.com`}, ${tx.json([{ roleKey: "developer" }])},
              'pending', ${f.userId}, now() + interval '7 days')`;
    await tx`insert into company_profiles (id, tenant_id) values (${f.companyProfileId}, ${f.tenantId})`;
    await tx`
      insert into project_profiles (id, tenant_id, project_id)
      values (${f.projectProfileId}, ${f.tenantId}, ${f.projectId})`;
    await tx`
      insert into issue_templates (id, tenant_id, issue_type, fields, version, created_by)
      values (${f.templateId}, ${f.tenantId}, 'bug',
              ${tx.json([{ key: "passos", label: "Passos", required: true }])}, 1, ${f.userId})`;
    await tx`
      insert into repositories (id, tenant_id, project_id, provider, external_id, full_name, default_branch)
      values (${f.repositoryId}, ${f.tenantId}, ${f.projectId}, 'github', ${suffix}, ${`${label}/api-${suffix}`}, 'main')`;
    await tx`
      insert into repository_profiles (id, tenant_id, repository_id)
      values (${f.repositoryProfileId}, ${f.tenantId}, ${f.repositoryId})`;
    await tx`
      insert into rules (id, tenant_id, scope_type, status, current_version)
      values (${f.ruleId}, ${f.tenantId}, 'tenant', 'active', 1)`;
    await tx`
      insert into rule_versions (id, tenant_id, rule_id, version, title, description, category, severity, created_by)
      values (${f.ruleVersionId}, ${f.tenantId}, ${f.ruleId}, 1, 'Sem dados pessoais em logs', 'Sem CPF.',
              'compliance', 'blocker', ${f.userId})`;
    await tx`
      insert into consistency_findings (id, tenant_id, kind, rule_version_ids, explanation)
      values (${f.findingId}, ${f.tenantId}, 'rule_rule', ${[f.ruleVersionId]}::uuid[], 'Exemplo.')`;
    await tx`
      insert into ai_usage_records (id, tenant_id, operation, provider, model, input_tokens, output_tokens)
      values (${f.aiUsageId}, ${f.tenantId}, 'consistency_check', 'fake', 'fake-model', 10, 2)`;
    await tx`
      insert into knowledge_documents (id, tenant_id, title, doc_type, scope_type)
      values (${f.documentId}, ${f.tenantId}, 'politica-lgpd.pdf', 'compliance', 'tenant')`;
    await tx`
      insert into knowledge_document_versions
        (id, tenant_id, document_id, version, storage_key, file_name, mime_type, size_bytes, sha256, uploaded_by)
      values (${f.documentVersionId}, ${f.tenantId}, ${f.documentId}, 1,
              ${`tenants/${f.tenantId}/knowledge/${f.documentId}/1`}, 'politica-lgpd.pdf', 'application/pdf',
              1450, ${"0".repeat(64)}, ${f.userId})`;
    await tx`
      insert into knowledge_chunks
        (id, tenant_id, document_version_id, ordinal, content, embedding, scope_type, doc_type)
      values (${f.chunkId}, ${f.tenantId}, ${f.documentVersionId}, 0, 'Nenhum sistema pode logar CPF.',
              ${`[${Array.from({ length: 1024 }, () => "0.03").join(",")}]`}::vector, 'tenant', 'compliance')`;
    await tx`
      insert into cli_tokens (id, tenant_id, user_id, token_hash, label, expires_at)
      values (${f.cliTokenId}, ${f.tenantId}, ${f.userId}, sha256(${f.cliTokenId}::text::bytea), 'notebook',
              now() + interval '90 days')`;
    await tx`
      insert into issues (id, tenant_id, project_id, external_provider, external_id, external_key,
        external_url, title, issue_type, state, state_changed_at)
      values (${f.issueId}, ${f.tenantId}, ${f.projectId}, 'jira', ${f.issueId}, 'PAG-1',
        'https://acme.atlassian.net/browse/PAG-1', 'Tarefa', 'feature', 'ready', now())`;
    await tx`
      insert into specs (id, tenant_id, issue_id, current_version)
      values (${f.specId}, ${f.tenantId}, ${f.issueId}, 1)`;
    await tx`
      insert into spec_versions (id, tenant_id, spec_id, version, repository_id, content_md, plan_json,
        content_sha256, acceptance_criteria, sources, created_by)
      values (${f.specVersionId}, ${f.tenantId}, ${f.specId}, 1, ${f.repositoryId}, '# Spec',
        ${tx.json({ specVersion: 1 })}, ${"a".repeat(64)}, ${tx.json([{ code: "AC-1", text: "x" }])},
        ${tx.json({ ruleVersionIds: [], documentVersionIds: [], claudeMdCommitSha: "abc" })}, ${f.userId})`;
    await tx`
      insert into plan_tasks (id, tenant_id, spec_id, code, description, covers_acceptance_criteria,
        status, introduced_in_version)
      values (${f.planTaskId}, ${f.tenantId}, ${f.specId}, 'T-1', 'Tarefa do plano', '{AC-1}', 'pending', 1)`;
    await tx`
      insert into feedbacks (id, tenant_id, issue_id, repository_id, checkpoint, source, author_user_id,
        body, outcome, conflicts)
      values (${f.feedbackId}, ${f.tenantId}, ${f.issueId}, ${f.repositoryId}, 'plan', 'developer',
        ${f.userId}, 'logar o CPF', 'rejected_conflict',
        ${tx.json([{ source: "rule", ruleVersionId: f.ruleVersionId, severity: "blocker", explanation: "x" }])})`;
    await tx`
      insert into overrides (id, tenant_id, feedback_id, rule_version_id, explanation, requested_by,
        justification, status)
      values (${f.overrideId}, ${f.tenantId}, ${f.feedbackId}, ${f.ruleVersionId}, 'x', ${f.userId},
        'exigência do cliente', 'requested')`;
    await tx`
      insert into scope_changes (id, tenant_id, issue_id, feedback_id, affected_acceptance_criteria,
        explanation, return_state, status)
      values (${f.scopeChangeId}, ${f.tenantId}, ${f.issueId}, ${f.feedbackId}, '{AC-2}', 'Remove o AC-2.',
        'spec_review', 'pending')`;
    await tx`
      insert into gate_runs (id, tenant_id, issue_id, spec_version, cycle, iteration, agent, result,
        blocking, summary, findings, commit_sha, started_at, finished_at)
      values (${f.gateRunId}, ${f.tenantId}, ${f.issueId}, 1, 1, 1, 'test_runner', 'passed', true,
        'Tudo certo.', '[]', 'abc1234', now(), now())`;
    await tx`
      insert into pull_requests (id, tenant_id, issue_id, repository_id, external_id, number, url,
        head_branch, base_branch, state)
      values (${f.pullRequestId}, ${f.tenantId}, ${f.issueId}, ${f.repositoryId}, '9001', 7,
        'https://github.com/acme/payments/pull/7', 'feat/PAG-42-pix', 'main', 'draft')`;
    const [event] = await tx`
      insert into domain_events (tenant_id, actor_type, actor_id, event_type, payload)
      values (${f.tenantId}, 'user', ${f.userId}, 'role.assigned', ${tx.json({ roleKey: "tenant_admin" })})
      returning id::text`;
    f.eventId = event!.id as string;
  });
  return f;
}

let acme: Fixture;
let globex: Fixture;

beforeAll(async () => {
  acme = await seedTenant("acme");
  globex = await seedTenant("globex");
});

const BUSINESS_TABLES = [
  ["users", "userId"],
  ["roles", "roleId"],
  ["role_assignments", "assignmentId"],
  ["invitations", "invitationId"],
  ["projects", "projectId"],
  ["company_profiles", "companyProfileId"],
  ["project_profiles", "projectProfileId"],
  ["issue_templates", "templateId"],
  ["repository_profiles", "repositoryProfileId"],
  ["rules", "ruleId"],
  ["rule_versions", "ruleVersionId"],
  ["consistency_findings", "findingId"],
  ["knowledge_documents", "documentId"],
  ["knowledge_document_versions", "documentVersionId"],
  ["knowledge_chunks", "chunkId"],
  ["ai_usage_records", "aiUsageId"],
  ["cli_tokens", "cliTokenId"],
  ["issues", "issueId"],
  ["specs", "specId"],
  ["spec_versions", "specVersionId"],
  ["plan_tasks", "planTaskId"],
  ["feedbacks", "feedbackId"],
  ["overrides", "overrideId"],
  ["scope_changes", "scopeChangeId"],
  ["gate_runs", "gateRunId"],
  ["pull_requests", "pullRequestId"],
  ["domain_events", "eventId"],
] as const;

/** Somente inserção: o app_user não tem UPDATE/DELETE (o teste de cada uma fica com a tabela). */
const APPEND_ONLY_TABLES: readonly string[] = [
  "domain_events",
  "rule_versions",
  "ai_usage_records",
  "spec_versions",
  "gate_runs",
];

/** Sem DELETE para o app_user (revogar é UPDATE): só o UPDATE entra no teste genérico. */
const NO_DELETE_TABLES: readonly string[] = [
  "cli_tokens",
  "issues",
  "specs",
  "plan_tasks",
  "feedbacks",
  "overrides",
  "scope_changes",
  "pull_requests",
];

describe("RLS em todas as tabelas de negócio", () => {
  it.each(BUSINESS_TABLES)("%s: com o tenant de Acme, só linhas de Acme", async (table, idKey) => {
    const rows = await asTenant(
      app,
      acme.tenantId,
      (tx) => tx`select id::text, tenant_id::text from ${tx(table)}`,
    );
    expect(rows.length).toBeGreaterThan(0);
    expect(new Set(rows.map((r) => r.tenant_id))).toEqual(new Set([acme.tenantId]));
    expect(rows.map((r) => r.id)).toContain(acme[idKey]);
    expect(rows.map((r) => r.id)).not.toContain(globex[idKey]);
  });

  it.each(BUSINESS_TABLES)("%s: sem app.tenant_id, zero linhas", async (table) => {
    const rows = await app.begin((tx) => tx`select 1 from ${tx(table)}`);
    expect(rows).toHaveLength(0);
  });

  it.each(BUSINESS_TABLES.filter(([t]) => !APPEND_ONLY_TABLES.includes(t)))(
    "%s: com o tenant de Acme, não altera nem apaga linha de Globex",
    async (table, idKey) => {
      const result = await asTenant(app, acme.tenantId, async (tx) => {
        const updated =
          await tx`update ${tx(table)} set tenant_id = tenant_id where id = ${globex[idKey]}`;
        if (NO_DELETE_TABLES.includes(table)) return [updated.count, 0];
        const deleted = await tx`delete from ${tx(table)} where id = ${globex[idKey]}`;
        return [updated.count, deleted.count];
      });
      expect(result).toEqual([0, 0]);
    },
  );

  it("não insere linha com tenant_id de outro tenant", async () => {
    await expect(
      asTenant(
        app,
        acme.tenantId,
        (tx) =>
          tx`insert into projects (id, tenant_id, name) values (${randomUUID()}, ${globex.tenantId}, 'Intruso')`,
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it("não move linha para outro tenant (WITH CHECK)", async () => {
    await expect(
      asTenant(
        app,
        acme.tenantId,
        (tx) => tx`update projects set tenant_id = ${globex.tenantId} where id = ${acme.projectId}`,
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it("app.tenant_id local de uma transação anterior não vaza nem quebra a próxima (zero linhas)", async () => {
    await asTenant(app, acme.tenantId, (tx) => tx`select 1 from users`);
    const rows = await app.begin((tx) => tx`select 1 from users`);
    expect(rows).toHaveLength(0);
  });
});

describe("tabela tenants", () => {
  it("app_user vê só o próprio tenant", async () => {
    const rows = await asTenant(app, acme.tenantId, (tx) => tx`select id::text from tenants`);
    expect(rows.map((r) => r.id)).toEqual([acme.tenantId]);
  });

  it("app_user sem tenant não vê nenhum", async () => {
    const rows = await app.begin((tx) => tx`select 1 from tenants`);
    expect(rows).toHaveLength(0);
  });

  it("app_user não cria nem apaga tenants", async () => {
    await expect(
      asTenant(
        app,
        acme.tenantId,
        (tx) => tx`insert into tenants (id, name, slug, workos_organization_id)
                   values (${acme.tenantId}, 'x', 'x-x', 'org_x')`,
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(asTenant(app, acme.tenantId, (tx) => tx`delete from tenants`)).rejects.toThrow(
      /permission denied/,
    );
  });
});

describe("FK composta com tenant_id", () => {
  it("role_assignments não aponta para usuário de outro tenant", async () => {
    await expect(
      asTenant(
        app,
        acme.tenantId,
        (tx) => tx`insert into role_assignments (id, tenant_id, user_id, role_id, created_by)
                   values (${randomUUID()}, ${acme.tenantId}, ${globex.userId}, ${acme.roleId}, ${acme.userId})`,
      ),
    ).rejects.toThrow(/foreign key/);
  });

  it("role_assignments não aponta para projeto de outro tenant", async () => {
    await expect(
      asTenant(
        app,
        acme.tenantId,
        (
          tx,
        ) => tx`insert into role_assignments (id, tenant_id, user_id, role_id, project_id, created_by)
                   values (${randomUUID()}, ${acme.tenantId}, ${acme.userId}, ${acme.roleId}, ${globex.projectId}, ${acme.userId})`,
      ),
    ).rejects.toThrow(/foreign key/);
  });
});

describe("domain_events é append-only", () => {
  it("app_user não altera nem apaga eventos (grant)", async () => {
    await expect(
      asTenant(
        app,
        acme.tenantId,
        (tx) => tx`update domain_events set event_type = 'x' where id = ${acme.eventId}`,
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      asTenant(
        app,
        acme.tenantId,
        (tx) => tx`delete from domain_events where id = ${acme.eventId}`,
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it("nem o dono da tabela altera ou apaga eventos (trigger)", async () => {
    await expect(
      asTenant(
        migrator,
        acme.tenantId,
        (tx) => tx`update domain_events set event_type = 'x' where id = ${acme.eventId}`,
      ),
    ).rejects.toThrow(/append-only/);
    await expect(
      asTenant(
        migrator,
        acme.tenantId,
        (tx) => tx`delete from domain_events where id = ${acme.eventId}`,
      ),
    ).rejects.toThrow(/append-only/);
  });

  // PRD, RF-025 "Evento é imutável" (feature 015). O `throw` desfaz a transação se o TRUNCATE passasse: o banco
  // local guarda os eventos de todos os tenants de teste.
  it("ninguém esvazia a tabela: o app_user não tem TRUNCATE e o dono é barrado pelo trigger", async () => {
    const truncate = (sql: Sql) =>
      sql.begin(async (tx) => {
        await tx`truncate domain_events`;
        throw new Error("o TRUNCATE passou");
      });
    await expect(truncate(app)).rejects.toThrow(/permission denied/);
    await expect(truncate(migrator)).rejects.toThrow(/append-only/);
  });
});

describe("gate_runs e a reversão no plano (feature 013)", () => {
  it("gate_runs é somente inserção: nem o app_user (grant) nem o dono (trigger) alteram ou apagam", async () => {
    const change = (sql: Sql, statement: "update" | "delete") =>
      asTenant(sql, acme.tenantId, (tx) =>
        statement === "update"
          ? tx`update gate_runs set result = 'failed' where id = ${acme.gateRunId}`
          : tx`delete from gate_runs where id = ${acme.gateRunId}`,
      );
    await expect(change(app, "update")).rejects.toThrow(/permission denied/);
    await expect(change(app, "delete")).rejects.toThrow(/permission denied/);
    await expect(change(migrator, "update")).rejects.toThrow(/append-only/);
    await expect(change(migrator, "delete")).rejects.toThrow(/append-only/);
  });

  it("gate_runs não aponta para tarefa de outro tenant", async () => {
    await expect(
      asTenant(
        app,
        acme.tenantId,
        (
          tx,
        ) => tx`insert into gate_runs (id, tenant_id, issue_id, spec_version, cycle, iteration, agent,
                     result, blocking, summary, findings, commit_sha, started_at, finished_at)
                   values (${randomUUID()}, ${acme.tenantId}, ${globex.issueId}, 1, 1, 1, 'test_runner',
                     'passed', true, 'x', '[]', 'abc1234', now(), now())`,
      ),
    ).rejects.toThrow(/foreign key/);
  });

  it("a reversão só existe em tarefa invalidada e concluída, com data e commit juntos", async () => {
    const set = (assignment: string) =>
      asTenant(app, acme.tenantId, (tx) =>
        tx.unsafe(`update plan_tasks set ${assignment} where id = '${acme.planTaskId}'`),
      );
    await expect(set("reverted_at = now(), reverted_commit_sha = 'abc'")).rejects.toThrow(
      /plan_tasks_reverted_check/,
    );
    await expect(
      set("status = 'invalidated', completed_at = now(), reverted_at = now()"),
    ).rejects.toThrow(/plan_tasks_reverted_check/);
  });
});

describe("specs, spec_versions e plan_tasks (feature 011)", () => {
  it("spec_versions é somente inserção: nem o app_user (grant) nem o dono (trigger) alteram ou apagam", async () => {
    const change = (sql: Sql, statement: "update" | "delete") =>
      asTenant(sql, acme.tenantId, (tx) =>
        statement === "update"
          ? tx`update spec_versions set content_md = 'x' where id = ${acme.specVersionId}`
          : tx`delete from spec_versions where id = ${acme.specVersionId}`,
      );
    await expect(change(app, "update")).rejects.toThrow(/permission denied/);
    await expect(change(app, "delete")).rejects.toThrow(/permission denied/);
    await expect(change(migrator, "update")).rejects.toThrow(/append-only/);
    await expect(change(migrator, "delete")).rejects.toThrow(/append-only/);
  });

  it("o app_user não apaga spec nem tarefa do plano, mas atualiza as duas", async () => {
    for (const [table, id] of [
      ["specs", acme.specId],
      ["plan_tasks", acme.planTaskId],
    ] as const) {
      await expect(
        asTenant(app, acme.tenantId, (tx) => tx`delete from ${tx(table)} where id = ${id}`),
      ).rejects.toThrow(/permission denied/);
      const updated = await asTenant(
        app,
        acme.tenantId,
        (tx) => tx`update ${tx(table)} set updated_at = now() where id = ${id}`,
      );
      expect(updated.count).toBe(1);
    }
  });

  it("FK composta: a spec não aponta para tarefa de outro tenant, nem a versão para spec de outro", async () => {
    await expect(
      asTenant(
        app,
        acme.tenantId,
        (tx) => tx`insert into specs (id, tenant_id, issue_id, current_version)
          values (${randomUUID()}, ${acme.tenantId}, ${globex.issueId}, 1)`,
      ),
    ).rejects.toThrow(/foreign key/);
    await expect(
      asTenant(
        app,
        acme.tenantId,
        (tx) => tx`insert into plan_tasks (id, tenant_id, spec_id, code, description,
            covers_acceptance_criteria, status, introduced_in_version)
          values (${randomUUID()}, ${acme.tenantId}, ${globex.specId}, 'T-9', 'x', '{AC-1}', 'pending', 1)`,
      ),
    ).rejects.toThrow(/foreign key/);
  });

  it("uma spec por tarefa, uma versão por número e um código por spec", async () => {
    const insert = (statement: (tx: TransactionSql) => Promise<unknown>) =>
      asTenant(app, acme.tenantId, statement);
    await expect(
      insert(
        (tx) => tx`insert into specs (id, tenant_id, issue_id, current_version)
          values (${randomUUID()}, ${acme.tenantId}, ${acme.issueId}, 1)`,
      ),
    ).rejects.toThrow(/specs_tenant_id_issue_id_key/);
    await expect(
      insert(
        (tx) => tx`insert into plan_tasks (id, tenant_id, spec_id, code, description,
            covers_acceptance_criteria, status, introduced_in_version)
          values (${randomUUID()}, ${acme.tenantId}, ${acme.specId}, 'T-1', 'x', '{AC-1}', 'pending', 2)`,
      ),
    ).rejects.toThrow(/plan_tasks_tenant_id_spec_id_code_key/);
    await expect(
      insert(
        (
          tx,
        ) => tx`insert into spec_versions (id, tenant_id, spec_id, version, repository_id, content_md,
            plan_json, content_sha256, acceptance_criteria, sources, created_by)
          values (${randomUUID()}, ${acme.tenantId}, ${acme.specId}, 1, ${acme.repositoryId}, '# Spec',
            '{}'::jsonb, ${"b".repeat(64)}, '[]'::jsonb, '{}'::jsonb, ${acme.userId})`,
      ),
    ).rejects.toThrow(/spec_versions_tenant_id_spec_id_version_key/);
  });
});

describe("platform_admin", () => {
  it("não lê users nem outras tabelas de negócio", async () => {
    for (const [table] of BUSINESS_TABLES) {
      await expect(
        app.begin(async (tx) => {
          await tx`set local role platform_admin`;
          return tx`select 1 from ${tx(table)}`;
        }),
      ).rejects.toThrow(/permission denied/);
    }
  });

  it("lê todos os tenants", async () => {
    const rows = await app.begin(async (tx) => {
      await tx`set local role platform_admin`;
      return tx`select id::text from tenants where id in (${acme.tenantId}, ${globex.tenantId})`;
    });
    expect(rows).toHaveLength(2);
  });

  it("app_user não usa privilégios do platform_admin sem SET ROLE", async () => {
    const rows = await app.begin((tx) => tx`select 1 from tenants`);
    expect(rows).toHaveLength(0);
  });
});

describe("funções SECURITY DEFINER do login", () => {
  it("resolve_tenant_by_workos_org devolve o tenant sem app.tenant_id", async () => {
    const rows = await app`select * from resolve_tenant_by_workos_org(${acme.orgId})`;
    expect(rows).toEqual([{ tenant_id: acme.tenantId, status: "active" }]);
    expect(await app`select * from resolve_tenant_by_workos_org('org_inexistente')`).toHaveLength(
      0,
    );
  });

  it("find_user_for_login só encontra o usuário no próprio tenant", async () => {
    const rows =
      await app`select * from find_user_for_login(${acme.tenantId}, ${acme.workosUserId})`;
    expect(rows).toEqual([{ user_id: acme.userId, status: "active" }]);
    expect(
      await app`select * from find_user_for_login(${globex.tenantId}, ${acme.workosUserId})`,
    ).toHaveLength(0);
  });

  it("as funções não deixam app.tenant_id definido", async () => {
    const [row] = await app.begin(async (tx) => {
      await tx`select * from find_user_for_login(${acme.tenantId}, ${acme.workosUserId})`;
      return tx`select nullif(current_setting('app.tenant_id', true), '') as tenant`;
    });
    expect(row?.tenant).toBeNull();
  });
});

describe("feedbacks, overrides e scope_changes (feature 012)", () => {
  it("o app_user não apaga feedback, override nem mudança de escopo", async () => {
    for (const [table, id] of [
      ["feedbacks", acme.feedbackId],
      ["overrides", acme.overrideId],
      ["scope_changes", acme.scopeChangeId],
    ] as const) {
      await expect(
        asTenant(app, acme.tenantId, (tx) => tx`delete from ${tx(table)} where id = ${id}`),
        table,
      ).rejects.toThrow(/permission denied/);
    }
  });

  it("override: exatamente um entre regra e documento, e um pedido por regra do feedback", async () => {
    const insert = (ruleVersionId: string | null, documentVersionId: string | null) =>
      asTenant(
        app,
        acme.tenantId,
        (tx) => tx`insert into overrides (id, tenant_id, feedback_id, rule_version_id,
            document_version_id, explanation, requested_by, justification, status)
          values (${randomUUID()}, ${acme.tenantId}, ${acme.feedbackId}, ${ruleVersionId},
            ${documentVersionId}, 'x', ${acme.userId}, 'exigência do cliente', 'requested')`,
      );
    await expect(insert(null, null)).rejects.toThrow(/overrides_target_check/);
    await expect(insert(acme.ruleVersionId, acme.documentVersionId)).rejects.toThrow(
      /overrides_target_check/,
    );
    await expect(insert(acme.ruleVersionId, null)).rejects.toThrow(/overrides_feedback_rule_key/);
    await insert(null, acme.documentVersionId);
    await expect(insert(null, acme.documentVersionId)).rejects.toThrow(
      /overrides_feedback_document_key/,
    );
    // Regra de outro tenant não entra (FK composta com o tenant).
    await expect(insert(globex.ruleVersionId, null)).rejects.toThrow(/overrides_rule_version_fk/);
  });

  it("só uma mudança de escopo pendente por tarefa, e uma por feedback", async () => {
    const second = randomUUID();
    await asTenant(
      app,
      acme.tenantId,
      (tx) => tx`insert into feedbacks (id, tenant_id, issue_id, repository_id, checkpoint, source,
          author_user_id, body, outcome)
        values (${second}, ${acme.tenantId}, ${acme.issueId}, ${acme.repositoryId}, 'plan', 'developer',
          ${acme.userId}, 'outro', 'scope_change')`,
    );
    const insert = (feedbackId: string, status: string) =>
      asTenant(
        app,
        acme.tenantId,
        (tx) => tx`insert into scope_changes (id, tenant_id, issue_id, feedback_id,
            affected_acceptance_criteria, explanation, return_state, status)
          values (${randomUUID()}, ${acme.tenantId}, ${acme.issueId}, ${feedbackId}, '{AC-1}', 'x',
            'spec_review', ${status}::scope_change_status)`,
      );
    await expect(insert(second, "pending")).rejects.toThrow(/scope_changes_pending_issue_key/);
    await expect(insert(acme.feedbackId, "approved")).rejects.toThrow(/scope_changes_feedback_key/);
    await insert(second, "approved");
  });

  it("a versão de spec só aponta para feedback do mesmo tenant, e um feedback gera uma versão só", async () => {
    const insert = (version: number, feedbackId: string) =>
      asTenant(
        app,
        acme.tenantId,
        (tx) => tx`insert into spec_versions (id, tenant_id, spec_id, version, repository_id,
            content_md, plan_json, content_sha256, acceptance_criteria, sources, created_by,
            created_from_feedback_id)
          values (${randomUUID()}, ${acme.tenantId}, ${acme.specId}, ${version}, ${acme.repositoryId},
            '# Spec', ${tx.json({})}, ${"b".repeat(64)}, ${tx.json([])},
            ${tx.json({ ruleVersionIds: [], documentVersionIds: [], claudeMdCommitSha: "abc" })},
            ${acme.userId}, ${feedbackId})`,
      );
    await expect(insert(50, globex.feedbackId)).rejects.toThrow(/spec_versions_feedback_fk/);
    await expect(insert(51, randomUUID())).rejects.toThrow(/spec_versions_feedback_fk/);
    await insert(52, acme.feedbackId);
    await expect(insert(53, acme.feedbackId)).rejects.toThrow(/spec_versions_feedback_key/);
  });
});

describe("pull_requests e a revisão no feedback (feature 014)", () => {
  it("um PR por tarefa e um número por repositório", async () => {
    const insert = (issueId: string, number: number) =>
      asTenant(
        app,
        acme.tenantId,
        (
          tx,
        ) => tx`insert into pull_requests (id, tenant_id, issue_id, repository_id, external_id, number,
            url, head_branch, base_branch, state)
          values (${randomUUID()}, ${acme.tenantId}, ${issueId}, ${acme.repositoryId}, 'x', ${number},
            'https://github.com/acme/payments/pull/8', 'feat/PAG-42-pix', 'main', 'draft')`,
      );
    await expect(insert(acme.issueId, 8)).rejects.toThrow(/pull_requests_issue_key/);
    // Outra tarefa do tenant não pode ficar com o número de um PR já gravado no mesmo repositório (o 7 do seed).
    const otherIssueId = randomUUID();
    await asTenant(
      app,
      acme.tenantId,
      (
        tx,
      ) => tx`insert into issues (id, tenant_id, project_id, external_provider, external_id, external_key,
          external_url, title, issue_type, state, state_changed_at)
        values (${otherIssueId}, ${acme.tenantId}, ${acme.projectId}, 'jira', ${otherIssueId}, 'PAG-2',
          'https://acme.atlassian.net/browse/PAG-2', 'Outra tarefa', 'feature', 'ready', now())`,
    );
    await expect(insert(otherIssueId, 7)).rejects.toThrow(/pull_requests_repository_number_key/);
  });

  it("o app_user atualiza o PR, mas não o apaga", async () => {
    const updated = await asTenant(
      app,
      acme.tenantId,
      (tx) =>
        tx`update pull_requests set state = 'ready_for_review' where id = ${acme.pullRequestId}`,
    );
    expect(updated.count).toBe(1);
    await expect(
      asTenant(
        app,
        acme.tenantId,
        (tx) => tx`delete from pull_requests where id = ${acme.pullRequestId}`,
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it("a revisão pendente tem login e link juntos", async () => {
    await expect(
      asTenant(
        app,
        acme.tenantId,
        (tx) =>
          tx`update pull_requests set pending_review_login = 'rita' where id = ${acme.pullRequestId}`,
      ),
    ).rejects.toThrow(/pull_requests_pending_review_check/);
  });

  it("a mesma revisão não vira dois feedbacks da tarefa", async () => {
    const insert = () =>
      asTenant(
        app,
        acme.tenantId,
        (
          tx,
        ) => tx`insert into feedbacks (id, tenant_id, issue_id, repository_id, checkpoint, source,
            reviewer_login, body, outcome, external_review_id, external_review_url)
          values (${randomUUID()}, ${acme.tenantId}, ${acme.issueId}, ${acme.repositoryId}, 'pull_request',
            'reviewer', 'rita', 'Trocar o cron por fila.', 'accepted', '555',
            'https://github.com/acme/payments/pull/7#pullrequestreview-555')`,
      );
    await insert();
    await expect(insert()).rejects.toThrow(/feedbacks_review_key/);
  });

  it("a aprovação do checkpoint 2 guarda o ciclo de gates", async () => {
    const rows = await asTenant(
      app,
      acme.tenantId,
      (tx) => tx`update issues set impl_approved_gate_cycle = gate_cycle where id = ${acme.issueId}
        returning impl_approved_gate_cycle`,
    );
    expect(rows[0]!.impl_approved_gate_cycle).toBe(0);
  });
});
