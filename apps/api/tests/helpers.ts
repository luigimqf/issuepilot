// Helpers dos testes de integração da API: app em memória com o adapter fake de identidade
// e Postgres real (papel app_user). Os dados de teste são semeados pelo próprio packages/db.
import type { INestApplication, Type } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import {
  createDbClient,
  enterTenant,
  eventsRepo,
  identityRepo,
  issuesRepo,
  knowledgeRepo,
  projectsRepo,
  statusMappingsRepo,
  type DbClient,
  type IssueInsert,
  type IssueRow,
} from "@issue-pilot/db";
import {
  BASE_ROLES,
  ROLE_KEYS,
  type AssignedIntakeJobData,
  type AssignedIntakeJobResult,
  type ClaudeMdRepositoryJobData,
  type IssueCommentJobData,
  type IssueContextJobData,
  type IssueContextJobResult,
  type IssueIntakeJobData,
  type IssueIntakeJobResult,
  type IssueSyncJobData,
  type KnowledgeIngestJobData,
  type RoleKey,
  type RuleConflictJobData,
  type RuleConflictJobResult,
  type RuleConsistencyJobData,
  type WebhookEventsJobData,
} from "@issue-pilot/domain";
import {
  createIntegrationProviders,
  encodeFakeSessionToken,
  FakeIdentityProvider,
  fakeOrganizationId,
  type FakeIntegrations,
  type IntegrationProviders,
} from "@issue-pilot/integrations";
import { FakeEmbedder, FileSystemDocumentStorage } from "@issue-pilot/knowledge";
import { OAUTH_BINDING_COOKIE, type CliTokenIssued } from "@issue-pilot/contracts";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { uuidv7 } from "uuidv7";
import { AppModule } from "../src/app.module.js";
import { configureApp } from "../src/app.js";
import type { AppConfig } from "../src/config.js";
import type {
  ClaudeMdConsistencyQueue,
  IntakeRun,
  KnowledgeIngestionQueue,
  RuleConsistencyQueue,
  WorkflowQueue,
} from "../src/infra/queues.js";

/** Fila fake: guarda os jobs que a API enfileiraria para o worker (nenhum teste da API usa o BullMQ). */
export class FakeRuleConsistencyQueue implements RuleConsistencyQueue {
  readonly jobs: RuleConsistencyJobData[] = [];

  async enqueue(job: RuleConsistencyJobData): Promise<void> {
    this.jobs.push(job);
  }

  /** Jobs de uma regra, na ordem em que entraram. */
  forRule(ruleId: string): RuleConsistencyJobData[] {
    return this.jobs.filter((job) => job.ruleId === ruleId);
  }
}

/** Fila fake da checagem `CLAUDE.md` × regra (feature 008): guarda os jobs que a API enfileiraria. */
export class FakeClaudeMdConsistencyQueue implements ClaudeMdConsistencyQueue {
  readonly jobs: ClaudeMdRepositoryJobData[] = [];

  async enqueue(job: ClaudeMdRepositoryJobData): Promise<void> {
    this.jobs.push(job);
  }

  /** Jobs de um repositório, na ordem em que entraram. */
  forRepository(repositoryId: string): ClaudeMdRepositoryJobData[] {
    return this.jobs.filter((job) => job.repositoryId === repositoryId);
  }
}

/** Fila fake da ingestão: guarda os jobs que a API enfileiraria para o worker. */
export class FakeKnowledgeIngestionQueue implements KnowledgeIngestionQueue {
  readonly jobs: KnowledgeIngestJobData[] = [];

  async enqueue(job: KnowledgeIngestJobData): Promise<void> {
    this.jobs.push(job);
  }

  /** Jobs de um documento, na ordem em que entraram. */
  forDocument(documentId: string): KnowledgeIngestJobData[] {
    return this.jobs.filter((job) => job.documentId === documentId);
  }
}

/**
 * Fila fake da feature 009 (`workflow`): guarda os jobs de sincronização, comentário e webhook. `failComments`
 * e `failWebhooks` simulam a fila fora do ar (esses dois enfileiramentos rejeitam; o de sincronização nunca).
 */
export class FakeWorkflowQueue implements WorkflowQueue {
  readonly syncJobs: IssueSyncJobData[] = [];
  readonly commentJobs: IssueCommentJobData[] = [];
  readonly webhookJobs: WebhookEventsJobData[] = [];
  failComments = false;
  failWebhooks = false;

  async enqueueSync(job: IssueSyncJobData): Promise<void> {
    this.syncJobs.push(job);
  }

  async enqueueComment(job: IssueCommentJobData): Promise<void> {
    if (this.failComments) throw new Error("fila fora do ar");
    this.commentJobs.push(job);
  }

  async enqueueWebhookEvents(job: WebhookEventsJobData): Promise<void> {
    if (this.failWebhooks) throw new Error("fila fora do ar");
    this.webhookJobs.push(job);
  }

  /** Ids dos comentários retirados da fila (o pedido não pôde ser registrado). */
  readonly cancelledComments: string[] = [];

  async cancelComment(job: IssueCommentJobData): Promise<boolean> {
    this.cancelledComments.push(job.commentId);
    return true;
  }

  syncFor(issueId: string): IssueSyncJobData[] {
    return this.syncJobs.filter((job) => job.issueId === issueId);
  }

  // ── Feature 010: entrada na pipeline pedida ao worker (ADR-0013) ──

  readonly issueIntakes: IssueIntakeJobData[] = [];
  readonly assignedIntakes: AssignedIntakeJobData[] = [];
  /** O que o "worker" responde; o teste troca para simular Jira fora do ar, prazo estourado etc. */
  issueIntakeResult: IntakeRun<IssueIntakeJobResult> = { status: "ok" };
  assignedIntakeResult: IntakeRun<AssignedIntakeJobResult> = { status: "ok" };
  /** O que o "worker" faz no banco antes de responder (ex. importar uma tarefa). */
  onIssueIntake?: (job: IssueIntakeJobData) => Promise<void>;
  onAssignedIntake?: (job: AssignedIntakeJobData) => Promise<void>;

  async runIssueIntake(job: IssueIntakeJobData): Promise<IntakeRun<IssueIntakeJobResult>> {
    this.issueIntakes.push(job);
    await this.onIssueIntake?.(job);
    return this.issueIntakeResult;
  }

  async runAssignedIntake(job: AssignedIntakeJobData): Promise<IntakeRun<AssignedIntakeJobResult>> {
    this.assignedIntakes.push(job);
    await this.onAssignedIntake?.(job);
    return this.assignedIntakeResult;
  }

  // ── Feature 011: contexto da spec e validação de conflito pedidos ao worker (ADR-0014) ──

  readonly issueContexts: IssueContextJobData[] = [];
  readonly conflictChecks: RuleConflictJobData[] = [];
  /** O que o "worker" leu no issue tracker; o teste troca para simular Jira fora do ar etc. */
  issueContextResult: IntakeRun<IssueContextJobResult> = {
    status: "ok",
    description: "",
    comments: [],
  };
  /** Veredito do "worker"; uma função julga pelo texto recebido. */
  conflictResult:
    | IntakeRun<RuleConflictJobResult>
    | ((job: RuleConflictJobData) => IntakeRun<RuleConflictJobResult>) = {
    status: "ok",
    conflicts: [],
  };
  /** O que acontece no banco enquanto a API espera o veredito (ex. outra sessão salva uma versão). */
  onConflictCheck?: (job: RuleConflictJobData) => Promise<void>;

  async runIssueContext(job: IssueContextJobData): Promise<IntakeRun<IssueContextJobResult>> {
    this.issueContexts.push(job);
    return this.issueContextResult;
  }

  async runRuleConflictCheck(job: RuleConflictJobData): Promise<IntakeRun<RuleConflictJobResult>> {
    this.conflictChecks.push(job);
    await this.onConflictCheck?.(job);
    return typeof this.conflictResult === "function"
      ? this.conflictResult(job)
      : this.conflictResult;
  }
}

export const PLATFORM_TOKEN = process.env.PLATFORM_ADMIN_TOKEN!;

export interface TestApp {
  app: INestApplication;
  baseUrl: string;
  fake: FakeIdentityProvider;
  /** Estado dos adapters fake de Jira/GitHub (webhooks registrados, apps desinstalados...). */
  integrations: FakeIntegrations;
  /** Jobs de consistência que a API enfileirou. */
  ruleQueue: FakeRuleConsistencyQueue;
  /** Jobs de ingestão que a API enfileirou. */
  knowledgeQueue: FakeKnowledgeIngestionQueue;
  /** Jobs da checagem `CLAUDE.md` × regra que a API enfileirou. */
  claudeMdQueue: FakeClaudeMdConsistencyQueue;
  /** Jobs da fila `workflow` (sincronização, comentários, webhooks) que a API enfileirou. */
  workflowQueue: FakeWorkflowQueue;
  /** Storage em arquivo (pasta temporária) e embedder fake da base de conhecimento. */
  knowledge: { storage: FileSystemDocumentStorage; embedder: FakeEmbedder };
  db: DbClient;
  close(): Promise<void>;
}

export async function createTestApp(
  options: {
    controllers?: Type[];
    fake?: FakeIdentityProvider;
    /** Ajustes na configuração (ex. limites baixos para testar o 429). */
    config?: (config: AppConfig) => AppConfig;
  } = {},
): Promise<TestApp> {
  const fake = options.fake ?? new FakeIdentityProvider();
  const integrations: IntegrationProviders = createIntegrationProviders({
    INTEGRATIONS_PROVIDER: "fake",
    NODE_ENV: "test",
    API_URL: process.env.API_URL,
  });
  const db = createDbClient(process.env.DATABASE_URL!, { max: 4 });
  const ruleQueue = new FakeRuleConsistencyQueue();
  const knowledgeQueue = new FakeKnowledgeIngestionQueue();
  const claudeMdQueue = new FakeClaudeMdConsistencyQueue();
  const workflowQueue = new FakeWorkflowQueue();
  const knowledge = {
    storage: new FileSystemDocumentStorage(mkdtempSync(join(tmpdir(), "ip-api-storage-"))),
    embedder: new FakeEmbedder(),
  };
  const moduleRef = await Test.createTestingModule({
    imports: [
      AppModule.register({
        identityProvider: fake,
        // Contadores do limitador separados por app de teste (o Redis é o do ambiente local), limites
        // altos e device flow sem intervalo: cada teste que exercita um limite o define.
        config: (base) => {
          const config: AppConfig = {
            ...base,
            cli: { ...base.cli, pollIntervalSeconds: 0 },
            rateLimits: {
              perTokenPerMinute: 100_000,
              deviceFlowPerIpPerMinute: 100_000,
              deviceApprovalPerUserPerMinute: 100_000,
              knowledgeSearchPerUserPerMinute: 100_000,
              ruleConflictPerUserPerMinute: 100_000,
              keyPrefix: `test-${uuidv7()}:`,
            },
          };
          return options.config ? options.config(config) : config;
        },
        integrations,
        db,
        ruleConsistencyQueue: ruleQueue,
        knowledge,
        knowledgeIngestionQueue: knowledgeQueue,
        claudeMdConsistencyQueue: claudeMdQueue,
        workflowQueue,
      }),
    ],
    controllers: options.controllers ?? [],
  }).compile();
  const app = configureApp(moduleRef.createNestApplication({ logger: false, rawBody: true }));
  await app.listen(0);
  const baseUrl = `${await app.getUrl()}/api`;
  return {
    app,
    baseUrl,
    fake,
    integrations: integrations.fake!,
    ruleQueue,
    knowledgeQueue,
    claudeMdQueue,
    workflowQueue,
    knowledge,
    db,
    close: async () => {
      await app.close();
      await db.close();
    },
  };
}

export interface SeededUser {
  id: string;
  workosUserId: string;
  email: string;
  name: string;
  token: string;
  assignmentIds: string[];
}

export interface SeededTenant {
  id: string;
  slug: string;
  name: string;
  orgId: string;
  roleIds: Record<RoleKey, string>;
  projects: Record<string, string>;
  users: Record<string, SeededUser>;
}

export interface SeedSpec {
  name: string;
  projects?: string[];
  users?: Record<
    string,
    {
      roles: Array<{ roleKey: RoleKey; project?: string }>;
      status?: "active" | "deactivated";
      /** Id no provedor de identidade; repita-o em outro tenant para a mesma pessoa em duas empresas. */
      workosUserId?: string;
    }
  >;
}

const suffix = () => uuidv7().slice(-8);

/** Cria um tenant completo direto no banco (com os papéis base), como o provisionamento faz. */
export async function seedTenant(db: DbClient, spec: SeedSpec): Promise<SeededTenant> {
  const id = uuidv7();
  const slug = `${spec.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${suffix()}`;
  const orgId = fakeOrganizationId(id);
  const roleIds = Object.fromEntries(ROLE_KEYS.map((k) => [k, uuidv7()])) as Record<
    RoleKey,
    string
  >;
  const projectsByName: Record<string, string> = {};
  const usersByLabel: Record<string, SeededUser> = {};

  await db.withPlatform(async (tx) => {
    await identityRepo.insertTenant(tx, { id, name: spec.name, slug, workosOrganizationId: orgId });
    await enterTenant(tx, id);
    await identityRepo.insertRoles(
      tx,
      ROLE_KEYS.map((key) => ({ id: roleIds[key], tenantId: id, key, ...BASE_ROLES[key] })),
    );
    await statusMappingsRepo.seedDefaultStatusMappings(tx, id, uuidv7);
  });

  await db.withTenant(id, async (tx) => {
    for (const name of spec.projects ?? []) {
      projectsByName[name] = uuidv7();
      await projectsRepo.insertProject(tx, { id: projectsByName[name]!, tenantId: id, name });
    }
    for (const [label, userSpec] of Object.entries(spec.users ?? {})) {
      const userId = uuidv7();
      const workosUserId = userSpec.workosUserId ?? `user_${label}_${suffix()}`;
      const email = `${label}@${slug}.test`;
      const name = label.charAt(0).toUpperCase() + label.slice(1);
      await identityRepo.insertUser(tx, { id: userId, tenantId: id, workosUserId, email, name });
      if (userSpec.status === "deactivated")
        await identityRepo.updateUser(tx, userId, { status: "deactivated" });
      const assignmentIds: string[] = [];
      for (const role of userSpec.roles) {
        const assignmentId = uuidv7();
        assignmentIds.push(assignmentId);
        await identityRepo.insertAssignment(tx, {
          id: assignmentId,
          tenantId: id,
          userId,
          roleId: roleIds[role.roleKey],
          projectId: role.project ? projectsByName[role.project]! : null,
          createdBy: userId,
        });
      }
      usersByLabel[label] = {
        id: userId,
        workosUserId,
        email,
        name,
        assignmentIds,
        token: encodeFakeSessionToken({ userId: workosUserId, organizationId: orgId, email, name }),
      };
    }
  });

  return {
    id,
    slug,
    name: spec.name,
    orgId,
    roleIds,
    projects: projectsByName,
    users: usersByLabel,
  };
}

/** Sessão fake de alguém que ainda não é User do tenant (convidado) ou de nenhuma organização. */
export function sessionToken(claims: {
  userId?: string;
  organizationId: string | null;
  email: string;
  name?: string;
}) {
  return encodeFakeSessionToken({
    userId: claims.userId ?? `user_${suffix()}`,
    organizationId: claims.organizationId,
    email: claims.email,
    name: claims.name ?? claims.email.split("@")[0]!,
  });
}

export interface ApiResponse<T = unknown> {
  status: number;
  body: T;
}

/** Chamada HTTP à API de teste com token Bearer opcional. */
export async function call<T = Record<string, unknown>>(
  baseUrl: string,
  method: string,
  path: string,
  options: { token?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<ApiResponse<T>> {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...options.headers,
      ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
      ...(options.body !== undefined ? { "content-type": "application/json" } : {}),
    },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : null) as T };
}

/** Emite um token de CLI pelo device flow (iniciar, confirmar com a sessão do console, trocar). */
export async function issueCliToken(
  baseUrl: string,
  sessionToken: string,
  options: { clientLabel?: string; tenantId?: string } = {},
): Promise<CliTokenIssued> {
  const started = await call<{ deviceCode: string; userCode: string }>(
    baseUrl,
    "POST",
    "/cli/device-authorizations",
    { body: { clientLabel: options.clientLabel ?? "notebook-de-teste", pluginVersion: "0.1.0" } },
  );
  if (started.status !== 201) throw new Error(`início falhou: ${JSON.stringify(started.body)}`);
  const approved = await call(
    baseUrl,
    "POST",
    `/cli/device-authorizations/${started.body.userCode}/approve`,
    { token: sessionToken, body: options.tenantId ? { tenantId: options.tenantId } : {} },
  );
  if (approved.status !== 204) {
    throw new Error(`confirmação falhou: ${JSON.stringify(approved.body)}`);
  }
  const issued = await call<CliTokenIssued>(baseUrl, "POST", "/cli/tokens", {
    body: { deviceCode: started.body.deviceCode },
  });
  if (issued.status !== 201) throw new Error(`troca falhou: ${JSON.stringify(issued.body)}`);
  return issued.body;
}

/** Início do fluxo OAuth/instalação como o console faz (T37): a URL do fornecedor e o cookie do state. */
export interface OAuthStart {
  url: URL;
  state: string;
  stateBinding: string;
  /** Header `Cookie` que o navegador de quem iniciou manda no callback. */
  cookie: string;
}

export async function startOAuth(
  baseUrl: string,
  token: string,
  provider: "jira" | "github",
): Promise<OAuthStart> {
  const res = await call<{ authorizeUrl: string; stateBinding: string }>(
    baseUrl,
    "POST",
    `/integrations/${provider}/oauth/start`,
    { token },
  );
  if (res.status !== 200) throw new Error(`start falhou: ${JSON.stringify(res.body)}`);
  const url = new URL(res.body.authorizeUrl);
  return {
    url,
    state: url.searchParams.get("state")!,
    stateBinding: res.body.stateBinding,
    cookie: `${OAUTH_BINDING_COOKIE}=${res.body.stateBinding}`,
  };
}

/** GET no callback da API (sem seguir o redirect), com o cookie do state quando dado. */
export function oauthCallback(
  baseUrl: string,
  provider: string,
  params: Record<string, string>,
  cookie?: string,
): Promise<Response> {
  return fetch(
    `${baseUrl}/integrations/${provider}/oauth/callback?${new URLSearchParams(params)}`,
    {
      redirect: "manual",
      headers: cookie ? { cookie } : {},
    },
  );
}

/**
 * Documento com a versão 1 na fila, gravado direto no banco (sem arquivo no storage): é para onde uma regra
 * sugerida pela IA aponta (`source_document_version_id` tem FK desde a feature 006).
 */
export async function seedDocumentVersion(
  db: DbClient,
  tenant: SeededTenant,
  options: {
    uploadedBy?: string;
    title?: string;
    scopeType?: "tenant" | "project" | "repository";
    scopeId?: string | null;
  } = {},
): Promise<{ documentId: string; versionId: string }> {
  const title = options.title ?? "politica-lgpd.pdf";
  const uploadedBy = options.uploadedBy ?? Object.values(tenant.users)[0]!.id;
  const doc = await db.withTenant(tenant.id, (tx) =>
    knowledgeRepo.insertDocument(tx, {
      id: uuidv7(),
      versionId: uuidv7(),
      tenantId: tenant.id,
      title,
      docType: "compliance",
      scopeType: options.scopeType ?? "tenant",
      scopeId: options.scopeId ?? null,
      uploadedBy,
      file: {
        fileName: title,
        mimeType: "application/pdf",
        sizeBytes: 1450,
        sha256: "a".repeat(64),
      },
    }),
  );
  return { documentId: doc.id, versionId: doc.versions[0]!.id };
}

/** Eventos de domínio do tenant (para conferir auditoria nos testes). */
let issueSeq = 0;

/** Tarefa gravada direto no banco (a importação do Jira é da feature 010). */
export function seedIssue(
  db: DbClient,
  tenant: SeededTenant,
  project: string,
  state: IssueInsert["state"],
  extra: Partial<IssueInsert> = {},
): Promise<IssueRow> {
  issueSeq += 1;
  const id = uuidv7();
  const key = extra.externalKey ?? `PAG-${issueSeq}`;
  return db.withTenant(tenant.id, (tx) =>
    issuesRepo.insertIssue(tx, {
      id,
      tenantId: tenant.id,
      projectId: tenant.projects[project]!,
      externalProvider: "jira",
      externalId: id,
      externalKey: key,
      externalUrl: `https://acme.atlassian.net/browse/${key}`,
      title: `Tarefa ${key}`,
      issueType: "feature",
      state,
      externalSyncStatus: "synced",
      ...extra,
    }),
  );
}

export function findIssue(db: DbClient, tenantId: string, issueId: string) {
  return db.withTenant(tenantId, (tx) => issuesRepo.findById(tx, issueId));
}

export function eventsOf(db: DbClient, tenantId: string, eventType: string) {
  return db.withTenant(tenantId, (tx) => eventsRepo.listEventsByType(tx, eventType));
}

/** O slug existe? (lido como platform_admin; não depende de paginação nem de execuções anteriores). */
export function slugExists(db: DbClient, slug: string) {
  return db.withPlatform((tx) => identityRepo.slugInUse(tx, slug));
}
