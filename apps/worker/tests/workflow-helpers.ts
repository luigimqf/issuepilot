// Dados dos testes da fila `workflow` (feature 009): tenant com projeto, mapeamento padrão, Jira conectado
// (fake) e tarefas gravadas direto no banco.
import { randomBytes } from "node:crypto";
import {
  enterTenant,
  eventsRepo,
  identityRepo,
  integrationsRepo,
  issuesRepo,
  projectsRepo,
  statusMappingsRepo,
  type DbClient,
  type IssueInsert,
  type IssueRow,
} from "@issue-pilot/db";
import type { IssueState, IssueSyncJobData } from "@issue-pilot/domain";
import {
  CredentialVault,
  FAKE_JIRA_SITE,
  LocalMasterKeyProvider,
  toJiraCredentials,
  type IntegrationProviders,
} from "@issue-pilot/integrations";
import { uuidv7 } from "uuidv7";

export const testVault = () =>
  new CredentialVault(new LocalMasterKeyProvider(randomBytes(32).toString("base64")));

export interface WorkflowTenant {
  tenantId: string;
  userId: string;
  projectId: string;
  integrationId: string;
  siteId: string;
}

export interface SeedContext {
  db: DbClient;
  providers: IntegrationProviders;
  vault: CredentialVault;
}

/** `scenario`: cenário do token do fake (`ok`, `unavailable`, `revoked`); `null` = sem Jira conectado. */
export async function seedWorkflowTenant(
  ctx: SeedContext,
  scenario: string | null = "ok",
): Promise<WorkflowTenant> {
  const tenantId = uuidv7();
  const userId = uuidv7();
  const projectId = uuidv7();
  const integrationId = uuidv7();
  // Um site por tenant: o estado do fake é compartilhado pelos testes do arquivo.
  const siteId = `cloud-${tenantId}`;
  await ctx.db.withPlatform(async (tx) => {
    await identityRepo.insertTenant(tx, {
      id: tenantId,
      name: "Workflow",
      slug: `workflow-${tenantId.slice(-12)}`,
      workosOrganizationId: `org_${tenantId}`,
    });
    await enterTenant(tx, tenantId);
    await identityRepo.insertUser(tx, {
      id: userId,
      tenantId,
      workosUserId: `user_${userId}`,
      email: `admin@${tenantId}.test`,
      name: "Admin",
    });
    await statusMappingsRepo.seedDefaultStatusMappings(tx, tenantId, uuidv7);
    await projectsRepo.insertProject(tx, {
      id: projectId,
      tenantId,
      name: "Pagamentos",
      issueTrackerProjectKey: "PAG",
    });
  });
  if (scenario !== null) {
    const { tokens } = await ctx.providers.fake!.issueTrackerAuth.exchangeCode(`fake-${scenario}`);
    await ctx.db.withTenant(tenantId, async (tx) => {
      await integrationsRepo.upsertConnectedIntegration(tx, {
        id: integrationId,
        tenantId,
        kind: "issue_tracker",
        provider: "jira",
        status: "connected",
        externalAccount: FAKE_JIRA_SITE.url,
        externalAccountId: siteId,
        grantedScopes: tokens.scopes,
        encryptedCredentials: await ctx.vault.seal(
          integrationsRepo.tenantDataKeyStore(tx),
          tenantId,
          toJiraCredentials(tokens),
        ),
        connectedBy: userId,
      });
    });
  }
  return { tenantId, userId, projectId, integrationId, siteId };
}

let seq = 0;

/** Tarefa no banco e, com `tracker`, a mesma tarefa no fake do Jira. */
export async function seedWorkflowIssue(
  ctx: SeedContext,
  t: WorkflowTenant,
  state: IssueState,
  options: {
    issue?: Partial<IssueInsert>;
    /** `null` = a tarefa não existe no Jira. */
    tracker?: { statusId?: string; labels?: string[] } | null;
  } = {},
): Promise<IssueRow> {
  seq += 1;
  const id = uuidv7();
  const key = `PAG-${seq}`;
  const row = await ctx.db.withTenant(t.tenantId, (tx) =>
    issuesRepo.insertIssue(tx, {
      id,
      tenantId: t.tenantId,
      projectId: t.projectId,
      externalProvider: "jira",
      externalId: id,
      externalKey: key,
      externalUrl: `https://acme.atlassian.net/browse/${key}`,
      title: `Tarefa ${key}`,
      issueType: "feature",
      state,
      ...options.issue,
    }),
  );
  if (options.tracker !== null) {
    ctx.providers.fake!.state.seedIssue(t.siteId, {
      id,
      key,
      projectKey: "PAG",
      issueType: "Story",
      summary: `Tarefa ${key}`,
      description: "",
      status: { id: options.tracker?.statusId ?? "10000", name: "A fazer" },
      labels: options.tracker?.labels ?? ["issue-pilot"],
      priority: null,
      url: `https://acme.atlassian.net/browse/${key}`,
      assignee: null,
      updatedAt: new Date(),
    });
  }
  return row;
}

/** Sobreposição do projeto para os estados informados. */
export function mapProjectState(
  ctx: SeedContext,
  t: WorkflowTenant,
  entries: Array<{ state: IssueState; statusId?: string | null; labels: string[] }>,
) {
  return ctx.db.withTenant(t.tenantId, (tx) =>
    statusMappingsRepo.replaceStatusMappings(
      tx,
      { tenantId: t.tenantId, projectId: t.projectId },
      entries.map((entry) => ({
        id: uuidv7(),
        state: entry.state,
        externalStatus: entry.statusId ?? null,
        externalStatusName: entry.statusId ? `Status ${entry.statusId}` : null,
        labels: entry.labels,
      })),
    ),
  );
}

export const trackerIssue = (ctx: SeedContext, t: WorkflowTenant, key: string) =>
  ctx.providers.fake!.state.issues.get(`${t.siteId}/${key}`)!;

export const findIssue = (ctx: SeedContext, t: WorkflowTenant, id: string) =>
  ctx.db.withTenant(t.tenantId, async (tx) => (await issuesRepo.findById(tx, id))!);

export const eventsOf = async (
  ctx: SeedContext,
  t: WorkflowTenant,
  type: string,
  issueId?: string,
) =>
  (await ctx.db.withTenant(t.tenantId, (tx) => eventsRepo.listEventsByType(tx, type))).filter(
    (event) => !issueId || event.issueId === issueId,
  );

/**
 * Enfileiramento simulado: guarda os jobs de sincronização pedidos e, em `restarted`, os que pediram para
 * recomeçar o job que espera nova tentativa (transição).
 */
export function syncRecorder() {
  const jobs: IssueSyncJobData[] = [];
  const restarted: string[] = [];
  return {
    jobs,
    restarted,
    enqueue: async (job: IssueSyncJobData, options?: { restart?: boolean }) => {
      jobs.push(job);
      if (options?.restart) restarted.push(job.issueId);
    },
  };
}
