// Preparação comum dos testes dos repositórios de feedback, override e mudança de escopo (feature 012).
import { randomUUID } from "node:crypto";
import { sql as rawSql } from "drizzle-orm";
import {
  createDbClient,
  feedbacksRepo,
  identityRepo,
  issuesRepo,
  projectsRepo,
  type DbClient,
} from "../src/index.js";

export function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Variável ${name} não definida (veja .env.example).`);
  return value;
}

export const openClient = (): DbClient => createDbClient(requiredEnv("DATABASE_URL"), { max: 2 });

export interface Tenant {
  tenantId: string;
  userId: string;
  leadId: string;
  projectId: string;
  otherProjectId: string;
  ruleVersionId: string;
  documentId: string;
  documentVersionId: string;
}

export async function createTenant(client: DbClient): Promise<Tenant> {
  const t: Tenant = {
    tenantId: randomUUID(),
    userId: randomUUID(),
    leadId: randomUUID(),
    projectId: randomUUID(),
    otherProjectId: randomUUID(),
    ruleVersionId: randomUUID(),
    documentId: randomUUID(),
    documentVersionId: randomUUID(),
  };
  const slug = `t-${t.tenantId.slice(0, 8)}`;
  const ruleId = randomUUID();
  await client.withPlatform((tx) =>
    tx.execute(rawSql`
      insert into tenants (id, name, slug, workos_organization_id)
      values (${t.tenantId}, ${`Tenant ${slug}`}, ${slug}, ${`org_${t.tenantId}`})`),
  );
  await client.withTenant(t.tenantId, async (tx) => {
    for (const [id, name] of [
      [t.userId, "Ana"],
      [t.leadId, "Lia"],
    ] as const) {
      await identityRepo.insertUser(tx, {
        id,
        tenantId: t.tenantId,
        workosUserId: `user_${id}`,
        email: `${name.toLowerCase()}-${slug}@exemplo.com`,
        name,
      });
    }
    await projectsRepo.insertProject(tx, {
      id: t.projectId,
      tenantId: t.tenantId,
      name: "Pagamentos",
    });
    await projectsRepo.insertProject(tx, {
      id: t.otherProjectId,
      tenantId: t.tenantId,
      name: "Checkout",
    });
    await tx.execute(rawSql`
      insert into rules (id, tenant_id, scope_type, status, current_version)
      values (${ruleId}, ${t.tenantId}, 'tenant', 'active', 3)`);
    await tx.execute(rawSql`
      insert into rule_versions (id, tenant_id, rule_id, version, title, description, category, severity)
      values (${t.ruleVersionId}, ${t.tenantId}, ${ruleId}, 3, 'Nunca registrar dados pessoais em logs',
        'x', 'security', 'blocker')`);
    await tx.execute(rawSql`
      insert into knowledge_documents (id, tenant_id, title, doc_type, scope_type, current_version)
      values (${t.documentId}, ${t.tenantId}, 'politica-lgpd.pdf', 'compliance', 'tenant', 2)`);
    await tx.execute(rawSql`
      insert into knowledge_document_versions (id, tenant_id, document_id, version, storage_key,
        file_name, mime_type, size_bytes, sha256, ingestion_status, uploaded_by)
      values (${t.documentVersionId}, ${t.tenantId}, ${t.documentId}, 2, 'k', 'politica-lgpd.pdf',
        'application/pdf', 10, ${"a".repeat(64)}, 'indexed', ${t.userId})`);
  });
  return t;
}

let n = 0;
export async function seedIssue(
  client: DbClient,
  t: Tenant,
  state: "spec_review" | "impl_review" | "needs_info" = "spec_review",
  projectId = t.projectId,
) {
  n += 1;
  const key = `PAG-${Date.now() % 100000}${n}`;
  return client.withTenant(t.tenantId, (tx) =>
    issuesRepo.insertIssue(tx, {
      id: randomUUID(),
      tenantId: t.tenantId,
      projectId,
      externalProvider: "jira",
      externalId: randomUUID(),
      externalKey: key,
      externalUrl: `https://acme.atlassian.net/browse/${key}`,
      title: `Tarefa ${n}`,
      issueType: "feature",
      state,
    }),
  );
}

type FeedbackInsert = Parameters<typeof feedbacksRepo.insertFeedback>[1];

export const feedbackInput = (
  t: Tenant,
  issueId: string,
  overrides: Partial<FeedbackInsert> = {},
): FeedbackInsert => ({
  id: randomUUID(),
  tenantId: t.tenantId,
  issueId,
  repositoryId: randomUUID(),
  checkpoint: "plan",
  source: "developer",
  authorUserId: t.userId,
  body: "logar o CPF do cliente para depurar",
  outcome: "rejected_conflict",
  conflicts: [
    {
      source: "rule",
      ruleVersionId: t.ruleVersionId,
      severity: "blocker",
      explanation: "Loga o CPF.",
    },
  ],
  ...overrides,
});

export const seedFeedback = (
  client: DbClient,
  t: Tenant,
  issueId: string,
  overrides: Partial<FeedbackInsert> = {},
) =>
  client.withTenant(t.tenantId, (tx) =>
    feedbacksRepo.insertFeedback(tx, feedbackInput(t, issueId, overrides)),
  );
