// Helpers compartilhados pelo aceite (playwright-bdd) e pelo e2e: tenants e pessoas são criados pelos
// fluxos reais — POST /platform/tenants → convite → primeiro login (sessão do adapter fake de identidade).
// Só projetos (API na feature 003) são semeados no banco.
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { APIRequestContext, Page } from "@playwright/test";
import { OAUTH_BINDING_COOKIE } from "@issue-pilot/contracts";
import { knowledgeRepo, projectsRepo, type DbClient } from "@issue-pilot/db";
import type { RoleKey } from "@issue-pilot/domain";
import {
  encodeFakeSessionToken,
  FAKE_JIRA_CLIENT_ID,
  FAKE_JIRA_SITE,
  FAKE_WEBHOOK_SECRETS,
  FakeGithubSharedStore,
  FakeJiraSharedStore,
  fakeOrganizationId,
  type FakeJiraComment,
  type FakeReview,
  type TrackerIssue,
} from "@issue-pilot/integrations";
import { Queue } from "bullmq";
import { Redis } from "ioredis";
import type postgres from "postgres";
import { apiUrl, appUrl } from "../e2e/urls.js";
import { E2E_FAKE_JIRA_DIR } from "./e2e-storage.js";

export const PLATFORM_TOKEN = process.env.PLATFORM_ADMIN_TOKEN ?? "e2e-only-platform-token";
/** Cookie que o console lê no modo IDENTITY_PROVIDER=fake (no lugar da sessão do AuthKit). */
export const FAKE_SESSION_COOKIE = "ip_fake_session";

/** Arquivo de exemplo da base de conhecimento (tests/fixtures/knowledge). */
export const knowledgeFixturePath = (name: string) =>
  resolve(import.meta.dirname, "../fixtures/knowledge", name);

/** Documento da base de conhecimento como a API devolve (só o que os testes leem). */
export interface DocumentBody {
  id: string;
  title: string;
  currentVersion: number;
  indexedVersion: number | null;
  archivedAt: string | null;
  versions: Array<{
    id: string;
    version: number;
    ingestionStatus: string;
    ingestionError: string | null;
  }>;
}

export interface SearchHitBody {
  content: string;
  score: number;
  documentVersionId: string;
  citation: { kind: string; id: string; title: string; version: string };
}

export interface ApiResult<T = Record<string, unknown>> {
  status: number;
  body: T;
}

export interface Person {
  email: string;
  name: string;
  workosUserId: string;
  token: string;
  id?: string;
}

export interface TenantFixture {
  id: string;
  name: string;
  slug: string;
  orgId: string;
  projects: Record<string, string>;
  people: Record<string, Person>;
  /** Espaço das tarefas deste tenant no fake do Jira (`World.connectJira`, feature 010). */
  jiraSpace?: string;
}

/**
 * Documento com a versão 1 na fila, gravado direto no banco (sem arquivo no storage): é para onde uma regra
 * sugerida pela IA aponta (`source_document_version_id` tem FK desde a feature 006).
 */
export async function seedDocumentVersion(
  db: DbClient,
  tenant: TenantFixture,
  title = "politica-lgpd.pdf",
): Promise<{ documentId: string; versionId: string }> {
  const doc = await db.withTenant(tenant.id, (tx) =>
    knowledgeRepo.insertDocument(tx, {
      id: randomUUID(),
      versionId: randomUUID(),
      tenantId: tenant.id,
      title,
      docType: "compliance",
      scopeType: "tenant",
      scopeId: null,
      uploadedBy: tenant.people.admin!.id!,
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

/** Tarefa da pipeline como os testes a leem do banco (feature 009). */
export interface IssueRow {
  id: string;
  state: string;
  previous_state: string | null;
  external_sync_status: string;
  external_sync_error: string | null;
}

/** PR da tarefa como os testes o leem do banco (feature 014). */
export interface PullRequestRow {
  id: string;
  number: number;
  url: string;
  state: string;
  head_branch: string;
  base_branch: string;
  pending_review_login: string | null;
}

/** Evento de domínio de uma tarefa (só o que os testes leem). */
export interface IssueEventRow {
  event_type: string;
  actor_type: string;
  actor_id: string | null;
  from_state: string | null;
  to_state: string | null;
  payload: Record<string, unknown>;
}

const base64url = (value: string | Buffer) => Buffer.from(value).toString("base64url");

export class World {
  tenants: Record<string, TenantFixture> = {};
  /** Pessoa "eu" do cenário. */
  me?: Person;
  meTenant?: TenantFixture;
  last?: ApiResult<unknown>;
  rows?: Array<Record<string, unknown>>;
  error?: unknown;
  data: Record<string, unknown> = {};
  /** Encerramentos do cenário (ex. a sessão de CLI), rodados pelo fixture ao fim. */
  cleanup: Array<() => Promise<void>> = [];

  /** Sufixo por execução: o banco de teste guarda execuções anteriores (slugs são únicos). */
  readonly runId = randomUUID().slice(0, 8);

  constructor(
    readonly request: APIRequestContext,
    readonly db: DbClient,
    readonly sql: postgres.Sql,
  ) {}

  async dispose(): Promise<void> {
    for (const close of this.cleanup.splice(0)) await close().catch(() => undefined);
  }

  async call<T = Record<string, unknown>>(
    method: string,
    path: string,
    options: { token?: string; body?: unknown; headers?: Record<string, string> } = {},
  ): Promise<ApiResult<T>> {
    const response = await this.request.fetch(`${apiUrl}${path}`, {
      method,
      headers: {
        ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
        ...options.headers,
      },
      data: options.body,
      failOnStatusCode: false,
    });
    const text = await response.text();
    const result = { status: response.status(), body: (text ? JSON.parse(text) : null) as T };
    this.last = result;
    return result;
  }

  slugFor(base: string): string {
    return `${base.toLowerCase()}-${this.runId}`;
  }

  person(email: string, orgId: string | null, name?: string): Person {
    const workosUserId = `user_${randomUUID()}`;
    const displayName = name ?? email.split("@")[0]!.replace(/^\w/, (c) => c.toUpperCase());
    return {
      email,
      name: displayName,
      workosUserId,
      token: encodeFakeSessionToken({
        userId: workosUserId,
        organizationId: orgId,
        email,
        name: displayName,
      }),
    };
  }

  /** Cria o tenant pela API de plataforma; o primeiro Tenant Admin entra pelo convite (primeiro login). */
  async createTenant(
    name: string,
    options: { projects?: string[]; slug?: string } = {},
  ): Promise<TenantFixture> {
    const slug = options.slug ?? this.slugFor(name);
    const adminEmail = `admin@${slug}.test`;
    const created = await this.call<{ id: string }>("POST", "/platform/tenants", {
      token: PLATFORM_TOKEN,
      body: { name, slug, adminEmail },
    });
    if (created.status !== 201) {
      throw new Error(`Falha ao criar tenant ${name}: ${JSON.stringify(created.body)}`);
    }
    const tenant: TenantFixture = {
      id: created.body.id,
      name,
      slug,
      orgId: fakeOrganizationId(created.body.id),
      projects: {},
      people: {},
    };
    tenant.people.admin = await this.login(this.person(adminEmail, tenant.orgId, `Admin ${name}`));
    for (const project of options.projects ?? []) {
      const id = randomUUID();
      await this.db.withTenant(tenant.id, (tx) =>
        projectsRepo.insertProject(tx, { id, tenantId: tenant.id, name: project }),
      );
      tenant.projects[project] = id;
    }
    this.tenants[name] = tenant;
    return tenant;
  }

  /** Primeiro login pela API (aceita o convite pendente). */
  async login(person: Person): Promise<Person> {
    const me = await this.call<{ user?: { id: string } }>("GET", "/me", { token: person.token });
    if (me.status !== 200) {
      throw new Error(`Login de ${person.email} falhou: ${JSON.stringify(me.body)}`);
    }
    person.id = me.body.user!.id;
    return person;
  }

  /** Convida pelo Tenant Admin e faz o primeiro login da pessoa. */
  async addPerson(
    tenant: TenantFixture,
    label: string,
    roleKey: RoleKey,
    project?: string,
    /** E-mail fixo do cenário (ex. "ana@acme.com"); o e-mail só precisa ser único dentro do tenant. */
    email = `${label}@${tenant.slug}.test`,
  ): Promise<Person> {
    const invited = await this.call("POST", "/invitations", {
      token: tenant.people.admin!.token,
      body: { email, roles: [{ roleKey, projectId: project ? tenant.projects[project] : null }] },
    });
    if (invited.status !== 201) {
      throw new Error(`Convite de ${email} falhou: ${JSON.stringify(invited.body)}`);
    }
    const person = await this.login(this.person(email, tenant.orgId));
    tenant.people[label] = person;
    return person;
  }

  /**
   * Conecta uma integração pela API, como o navegador faria: POST .../oauth/start e GET na URL de
   * autorização do adapter fake (que aponta direto para o callback), com o cookie `ip_oauth_binding` que o
   * console grava ao iniciar. `query` troca parâmetros da volta (ex. `code: "fake-revoked"`,
   * `installation_id`). Devolve o `resultado` e a query usada.
   */
  async connectIntegration(
    tenant: TenantFixture,
    provider: "jira" | "github",
    query: Record<string, string | null> = {},
  ): Promise<{ resultado: string | null; params: URLSearchParams }> {
    const started = await this.call<{ authorizeUrl: string; stateBinding: string }>(
      "POST",
      `/integrations/${provider}/oauth/start`,
      { token: tenant.people.admin!.token },
    );
    if (started.status !== 200) {
      throw new Error(`Início da conexão falhou: ${JSON.stringify(started.body)}`);
    }
    const url = new URL(started.body.authorizeUrl);
    for (const [key, value] of Object.entries(query)) {
      if (value === null) url.searchParams.delete(key);
      else url.searchParams.set(key, value);
    }
    const back = await this.request.fetch(url.toString(), {
      maxRedirects: 0,
      failOnStatusCode: false,
      headers: { cookie: `${OAUTH_BINDING_COOKIE}=${started.body.stateBinding}` },
    });
    const location = back.headers()["location"];
    const resultado = location ? new URL(location).searchParams.get("resultado") : null;
    return { resultado, params: url.searchParams };
  }

  /**
   * Vincula a conta do Jira da pessoa pela API, como o navegador faria (feature 016): início em Minha conta e
   * volta do fornecedor com o cookie do `state`. `code` escolhe o cenário do fake. Devolve o `resultado`.
   */
  async linkJiraAccount(person: Person, code: string): Promise<string | null> {
    const started = await this.call<{ authorizeUrl: string; stateBinding: string }>(
      "POST",
      "/me/linked-accounts/jira/link",
      { token: person.token },
    );
    if (started.status !== 200) {
      throw new Error(`Início do vínculo falhou: ${JSON.stringify(started.body)}`);
    }
    const url = new URL(started.body.authorizeUrl);
    url.searchParams.set("code", code);
    const back = await this.request.fetch(url.toString(), {
      maxRedirects: 0,
      failOnStatusCode: false,
      headers: { cookie: `${OAUTH_BINDING_COOKIE}=${started.body.stateBinding}` },
    });
    const location = back.headers()["location"];
    return location ? new URL(location).searchParams.get("resultado") : null;
  }

  /** Conta do Jira gravada no usuário (a API nunca a devolve) e o responsável das tarefas dele. */
  async trackerAccountOf(tenant: TenantFixture, userId: string): Promise<string | null> {
    const rows = await this.asTenant(
      tenant.id,
      (tx) =>
        tx<Array<{ issue_tracker_account_id: string | null }>>`
          select issue_tracker_account_id from users where id = ${userId}`,
    );
    return rows[0]?.issue_tracker_account_id ?? null;
  }

  /**
   * Projeto pronto para a saúde da configuração (feature 008): Jira e GitHub conectados (fake), repositório
   * do fake vinculado, perfil do projeto, uma regra ativa, templates e DoR. Cada opção tira uma parte, para
   * o cenário que precisa dela pendente. Devolve os ids do projeto e do repositório.
   */
  async configureProject(
    tenant: TenantFixture,
    options: {
      project?: string;
      repository?: string;
      /** `null` = sem perfil; chaves sobrepõem o perfil completo. */
      profile?: Record<string, string | null> | null;
      rule?: boolean;
      /** Tipos com template no tenant (padrão: os quatro). */
      templates?: string[];
    } = {},
  ): Promise<{ projectId: string; repositoryId: string }> {
    const admin = tenant.people.admin!.token;
    const ok = (result: ApiResult<unknown>, status: number, what: string) => {
      if (result.status !== status) {
        throw new Error(`${what} falhou (${result.status}): ${JSON.stringify(result.body)}`);
      }
    };
    // O Jira é conectado com um espaço próprio no fake: as tarefas deste tenant ficam separadas das dos
    // outros cenários, que usam as mesmas chaves (PAG-42) no mesmo site.
    await this.connectJira(tenant);
    const { resultado } = await this.connectIntegration(tenant, "github");
    if (resultado !== "conectado") throw new Error(`Conexão github: ${resultado}`);
    const name = options.project ?? "Pagamentos";
    const created = await this.call<{ id: string }>("POST", "/projects", {
      token: admin,
      body: { name },
    });
    ok(created, 201, "Criar projeto");
    tenant.projects[name] = created.body.id;

    const fullName = options.repository ?? "acme/payments";
    const available = await this.call<{ data: Array<{ externalId: string; fullName: string }> }>(
      "GET",
      "/integrations/git/repositories",
      { token: admin },
    );
    const repo = available.body.data.find((r) => r.fullName === fullName);
    if (!repo) throw new Error(`${fullName} não está na instalação do fake.`);
    const linked = await this.call<{ id: string }>(
      "POST",
      `/projects/${created.body.id}/repositories`,
      { token: admin, body: { externalId: repo.externalId } },
    );
    ok(linked, 201, "Vincular repositório");

    if (options.profile !== null) {
      const profile = await this.call("PUT", `/projects/${created.body.id}/profile`, {
        token: admin,
        body: {
          stack: "Node 22, TypeScript",
          // `node` existe em qualquer máquina que roda estes testes: os comandos são "executáveis".
          testCommand: "node --test",
          lintCommand: "node --check index.js",
          typecheckCommand: "node --check index.js",
          buildCommand: "node build.js",
          branchConvention: "feat/{issueKey}-{slug}",
          commitConvention: "Conventional Commits",
          prConvention: "Título no imperativo; descrição com o contexto.",
          ...options.profile,
        },
      });
      ok(profile, 200, "Salvar perfil do projeto");
    }
    if (options.rule !== false) {
      const rule = await this.call("POST", "/rules", {
        token: admin,
        body: {
          title: `Migrações precisam ser reversíveis ${this.runId}`,
          description: "Toda migração de banco tem o script de reversão.",
          category: "architecture",
          severity: "warning",
          scopeType: "tenant",
          scopeId: null,
        },
      });
      ok(rule, 201, "Criar regra");
    }
    for (const issueType of options.templates ?? ["feature", "bug", "chore", "spike"]) {
      const template = await this.call("POST", "/issue-templates", {
        token: admin,
        body: {
          issueType,
          fields: [
            {
              key: "criterios_de_aceite",
              label: "Critérios de aceite",
              required: true,
              help: null,
              example: null,
            },
          ],
        },
      });
      ok(template, 201, `Criar template ${issueType}`);
    }
    const dor = await this.call("PUT", "/company-profile", {
      token: admin,
      body: { definitionOfReady: [{ criterion: "Critérios de aceite escritos." }] },
    });
    ok(dor, 200, "Salvar a DoR");
    return { projectId: created.body.id, repositoryId: linked.body.id };
  }

  /** Achados abertos de `CLAUDE.md` × regra do tenant, lidos direto do banco (feature 008). */
  async openClaudeMdFindings(
    tenant: TenantFixture,
  ): Promise<Array<{ repository_id: string; explanation: string; rule_version_ids: string[] }>> {
    return this.sql.begin(async (tx) => {
      await tx`select set_config('app.tenant_id', ${tenant.id}, true)`;
      return tx<Array<{ repository_id: string; explanation: string; rule_version_ids: string[] }>>`
        select repository_id, explanation, rule_version_ids from consistency_findings
        where kind = 'claude_md_rule' and resolved_at is null`;
    }) as Promise<
      Array<{ repository_id: string; explanation: string; rule_version_ids: string[] }>
    >;
  }

  /** Documento com a versão 1 na fila, para uma regra sugerida apontar (ver `seedDocumentVersion`). */
  seedDocumentVersion(tenant: TenantFixture, title?: string) {
    return seedDocumentVersion(this.db, tenant, title);
  }

  /**
   * Envia um arquivo de exemplo à base de conhecimento pela API (multipart), como o console faz. Com
   * `documentId`, envia uma nova versão do documento.
   */
  async uploadDocument(
    token: string,
    fixture: string,
    options: { documentId?: string; fields?: Record<string, string>; fileName?: string } = {},
  ): Promise<ApiResult<DocumentBody>> {
    const path = options.documentId
      ? `/knowledge/documents/${options.documentId}/versions`
      : "/knowledge/documents";
    const response = await this.request.fetch(`${apiUrl}${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      multipart: {
        file: {
          name: options.fileName ?? fixture,
          mimeType: "application/octet-stream",
          buffer: readFileSync(knowledgeFixturePath(fixture)),
        },
        ...(options.documentId ? {} : { docType: "compliance", scopeType: "tenant" }),
        ...options.fields,
      },
      failOnStatusCode: false,
    });
    const text = await response.text();
    const result = {
      status: response.status(),
      body: (text ? JSON.parse(text) : null) as DocumentBody,
    };
    this.last = result;
    return result;
  }

  /** Espera o worker terminar a ingestão da versão mais nova do documento e devolve o documento. */
  async waitForIngestion(
    token: string,
    documentId: string,
    status: "indexed" | "failed" = "indexed",
  ): Promise<DocumentBody> {
    const deadline = Date.now() + 30_000;
    for (;;) {
      const res = await this.call<DocumentBody>("GET", `/knowledge/documents/${documentId}`, {
        token,
      });
      const current = res.body?.versions?.[0]?.ingestionStatus;
      if (res.status === 200 && current === status) return res.body;
      if (res.status !== 200 || (current !== "pending" && current !== "processing")) {
        throw new Error(
          `Ingestão terminou em "${current}" (esperado "${status}"); HTTP ${res.status}.`,
        );
      }
      if (Date.now() > deadline) {
        throw new Error(
          `A ingestão não terminou em 30 s (status "${current}"). O worker está no ar?`,
        );
      }
      await new Promise((done) => setTimeout(done, 250));
    }
  }

  /** Envia o arquivo de exemplo e espera a indexação. */
  async indexDocument(
    token: string,
    fixture: string,
    options: { documentId?: string; fields?: Record<string, string> } = {},
  ): Promise<DocumentBody> {
    const sent = await this.uploadDocument(token, fixture, options);
    if (sent.status !== 202) {
      throw new Error(`Envio de ${fixture} falhou: ${JSON.stringify(sent.body)}`);
    }
    return this.waitForIngestion(token, sent.body.id);
  }

  /** Busca na base de conhecimento (MCP `search_knowledge`). */
  async searchKnowledge(
    token: string,
    body: { query: string; repositoryId?: string; limit?: number },
  ): Promise<SearchHitBody[]> {
    const res = await this.call<{ data: SearchHitBody[] }>("POST", "/knowledge/search", {
      token,
      body,
    });
    if (res.status !== 200) throw new Error(`Busca falhou: ${JSON.stringify(res.body)}`);
    return res.body.data;
  }

  /**
   * A mesma pessoa (mesma identidade no provedor) em outro tenant: convite com o mesmo e-mail e primeiro
   * login na organização de lá. Devolve a pessoa com a sessão do outro tenant.
   */
  async addSamePerson(
    tenant: TenantFixture,
    label: string,
    roleKey: RoleKey,
    base: Person,
  ): Promise<Person> {
    const invited = await this.call("POST", "/invitations", {
      token: tenant.people.admin!.token,
      body: { email: base.email, roles: [{ roleKey, projectId: null }] },
    });
    if (invited.status !== 201) {
      throw new Error(`Convite de ${base.email} falhou: ${JSON.stringify(invited.body)}`);
    }
    const person = await this.login({
      email: base.email,
      name: base.name,
      workosUserId: base.workosUserId,
      token: encodeFakeSessionToken({
        userId: base.workosUserId,
        organizationId: tenant.orgId,
        email: base.email,
        name: base.name,
      }),
    });
    tenant.people[label] = person;
    return person;
  }

  /** Emite um token de CLI para a pessoa pelo device flow da API (iniciar, confirmar, trocar). */
  async issueCliToken(
    person: Person,
    clientLabel = "notebook-de-teste",
  ): Promise<{ id: string; token: string }> {
    const started = await this.call<{ deviceCode: string; userCode: string }>(
      "POST",
      "/cli/device-authorizations",
      { body: { clientLabel, pluginVersion: "0.1.0" } },
    );
    if (started.status !== 201) {
      throw new Error(`Início do device flow falhou: ${JSON.stringify(started.body)}`);
    }
    const approved = await this.call(
      "POST",
      `/cli/device-authorizations/${started.body.userCode}/approve`,
      { token: person.token, body: {} },
    );
    if (approved.status !== 204) {
      throw new Error(`Confirmação do código falhou: ${JSON.stringify(approved.body)}`);
    }
    const issued = await this.call<{ id: string; token: string }>("POST", "/cli/tokens", {
      body: { deviceCode: started.body.deviceCode },
    });
    if (issued.status !== 201) {
      throw new Error(`Troca do código falhou: ${JSON.stringify(issued.body)}`);
    }
    return { id: issued.body.id, token: issued.body.token };
  }

  /**
   * Apaga do Redis as chaves de um código do device flow: é o que o fim do TTL de 10 minutos faz
   * (chaves de `DeviceFlowService`: `cli:usercode:<código>` aponta para `cli:device:<hash>`).
   */
  async expireDeviceCode(userCode: string): Promise<void> {
    const redis = new Redis(process.env.REDIS_URL || "redis://localhost:6379", {
      maxRetriesPerRequest: 2,
    });
    try {
      const deviceKey = await redis.get(`cli:usercode:${userCode}`);
      if (!deviceKey) throw new Error(`Código ${userCode} não está no Redis.`);
      await redis.del(`cli:usercode:${userCode}`, `cli:device:${deviceKey}`);
    } finally {
      redis.disconnect();
    }
  }

  // ── Feature 009: tarefas, eventos, webhooks e o job de timeout ──

  /** Roda como `app_user` com o tenant definido (mesma conexão dos cenários de RLS). */
  private async asTenant<T>(
    tenantId: string,
    fn: (tx: postgres.TransactionSql) => Promise<T>,
  ): Promise<T> {
    return (await this.sql.begin(async (tx) => {
      await tx`select set_config('app.tenant_id', ${tenantId}, true)`;
      return fn(tx);
    })) as T;
  }

  /**
   * Tarefa gravada direto no banco (a importação do Jira é da feature 010), com o próprio id como id
   * externo. `minutesInState` atrasa o `state_changed_at` (cenário do timeout).
   */
  async seedIssue(
    tenant: TenantFixture,
    projectId: string,
    key: string,
    state: string,
    options: {
      previousState?: string | null;
      minutesInState?: number;
      /** Resultado da sincronização com o Jira (padrão: `synced`). */
      sync?: { status: "pending" | "failed"; error?: string };
      /** Responsável (feature 010); sem ele, a tarefa não tem responsável. */
      assigneeUserId?: string;
    } = {},
  ): Promise<string> {
    const id = randomUUID();
    const minutes = options.minutesInState ?? 0;
    await this.asTenant(tenant.id, async (tx) => {
      await tx`insert into issues (id, tenant_id, project_id, external_provider, external_id, external_key,
          external_url, title, issue_type, state, state_changed_at, previous_state, external_sync_status,
          external_sync_error, assignee_user_id)
        values (${id}, ${tenant.id}, ${projectId}, 'jira', ${id}, ${key},
          ${`https://acme.atlassian.net/browse/${key}`}, ${`Tarefa ${key}`}, 'feature', ${state}::issue_state,
          now() - make_interval(mins => ${minutes}), ${options.previousState ?? null}::issue_state,
          ${options.sync?.status ?? "synced"}, ${options.sync?.error ?? null},
          ${options.assigneeUserId ?? null})`;
    });
    return id;
  }

  /**
   * Spec com a versão 1 e uma tarefa do plano, gravada direto no banco (feature 011): para os cenários de
   * outras features que começam com a tarefa já em `spec_review`. Os de RF-017 geram a spec pelo fluxo real.
   */
  async seedSpec(tenant: TenantFixture, issueId: string): Promise<void> {
    const [specId, versionId, taskId] = [randomUUID(), randomUUID(), randomUUID()];
    const plan = { specVersion: 1, tasks: [{ code: "T-1", status: "pending" }] };
    await this.asTenant(tenant.id, async (tx) => {
      await tx`insert into specs (id, tenant_id, issue_id, current_version)
        values (${specId}, ${tenant.id}, ${issueId}, 1)`;
      await tx`insert into spec_versions (id, tenant_id, spec_id, version, repository_id, content_md,
          plan_json, content_sha256, acceptance_criteria, sources, created_by)
        values (${versionId}, ${tenant.id}, ${specId}, 1, ${randomUUID()}, '# Spec',
          ${tx.json(plan)}, ${"0".repeat(64)}, ${tx.json([{ code: "AC-1", text: "Critério." }])},
          ${tx.json({ ruleVersionIds: [], documentVersionIds: [], claudeMdCommitSha: "seed" })},
          ${tenant.people.admin!.id!})`;
      await tx`insert into plan_tasks (id, tenant_id, spec_id, code, description,
          covers_acceptance_criteria, status, introduced_in_version)
        values (${taskId}, ${tenant.id}, ${specId}, 'T-1', 'Tarefa do plano', '{AC-1}', 'pending', 1)`;
    });
  }

  /**
   * Resultado da Definition of Ready de uma tarefa gravada direto no banco (feature 012): a entrada real o
   * grava ao importar a tarefa, e a decisão de uma mudança de escopo só leva a `ready` com a DoR passando.
   */
  async setIssueDor(
    tenant: TenantFixture,
    issueId: string,
    result: "passed" | "missing_fields",
  ): Promise<void> {
    await this.asTenant(
      tenant.id,
      (tx) => tx`update issues set dor_result = ${result} where id = ${issueId}`,
    );
  }

  async issueRow(tenant: TenantFixture, issueId: string): Promise<IssueRow> {
    const rows = await this.asTenant(
      tenant.id,
      (tx) => tx<
        IssueRow[]
      >`select id, state, previous_state, external_sync_status, external_sync_error
        from issues where id = ${issueId}`,
    );
    return rows[0]!;
  }

  /** Eventos da tarefa, do mais antigo ao mais novo (opcionalmente de um tipo). */
  async issueEvents(
    tenant: TenantFixture,
    issueId: string,
    eventType?: string,
  ): Promise<IssueEventRow[]> {
    const rows = await this.asTenant(
      tenant.id,
      (tx) => tx<
        IssueEventRow[]
      >`select event_type, actor_type, actor_id, from_state, to_state, payload
        from domain_events where issue_id = ${issueId} order by id`,
    );
    return eventType ? rows.filter((row) => row.event_type === eventType) : [...rows];
  }

  /** `spec_version` dos eventos de um tipo da tarefa, do mais antigo ao mais novo (feature 011). */
  async eventSpecVersions(
    tenant: TenantFixture,
    issueId: string,
    eventType: string,
  ): Promise<Array<number | null>> {
    const rows = await this.asTenant(
      tenant.id,
      (tx) => tx<Array<{ spec_version: number | null }>>`select spec_version from domain_events
        where issue_id = ${issueId} and event_type = ${eventType} order by id`,
    );
    return rows.map((row) => row.spec_version);
  }

  /** Eventos do tenant de um tipo, do mais antigo ao mais novo. */
  async tenantEvents(tenant: TenantFixture, eventType: string): Promise<IssueEventRow[]> {
    const rows = await this.asTenant(
      tenant.id,
      (tx) => tx<
        IssueEventRow[]
      >`select event_type, actor_type, actor_id, from_state, to_state, payload
        from domain_events where event_type = ${eventType} order by id`,
    );
    return [...rows];
  }

  /** Sobreposição do mapeamento num projeto, direto no banco (aceita um status que o Jira não tem). */
  async setProjectStatusMapping(
    tenant: TenantFixture,
    projectId: string,
    state: string,
    mapping: { statusId: string | null; statusName: string | null; labels: string[] },
  ): Promise<void> {
    await this.asTenant(tenant.id, async (tx) => {
      await tx`delete from status_mappings where project_id = ${projectId} and state = ${state}::issue_state`;
      await tx`insert into status_mappings (id, tenant_id, project_id, state, external_status,
          external_status_name, labels)
        values (${randomUUID()}, ${tenant.id}, ${projectId}, ${state}::issue_state, ${mapping.statusId},
          ${mapping.statusName}, ${mapping.labels})`;
    });
  }

  async jiraIntegration(
    tenant: TenantFixture,
  ): Promise<{ id: string; cloudId: string; webhookIds: number[] }> {
    const rows = await this.asTenant(
      tenant.id,
      (tx) => tx<
        Array<{ id: string; external_account_id: string; webhook_external_ids: string[] }>
      >`select id, external_account_id, webhook_external_ids
        from integrations where provider = 'jira'`,
    );
    return {
      id: rows[0]!.id,
      cloudId: rows[0]!.external_account_id,
      webhookIds: rows[0]!.webhook_external_ids.map(Number),
    };
  }

  async githubInstallationId(tenant: TenantFixture): Promise<string> {
    const rows = await this.asTenant(
      tenant.id,
      (tx) => tx<
        Array<{ external_account_id: string }>
      >`select external_account_id from integrations
        where provider = 'github'`,
    );
    return rows[0]!.external_account_id;
  }

  async webhookDeliveries(tenant: TenantFixture, deliveryId: string): Promise<string[]> {
    const rows = await this.asTenant(
      tenant.id,
      (tx) => tx<Array<{ status: string }>>`select status from webhook_deliveries
        where delivery_id = ${deliveryId}`,
    );
    return rows.map((row) => row.status);
  }

  /**
   * Conecta o Jira (fake) com um espaço próprio do tenant na pasta compartilhada do fake. `scenario` troca o
   * cenário do fornecedor (ex. `unavailable`), mantendo o espaço.
   */
  async connectJira(tenant: TenantFixture, scenario = "ok"): Promise<void> {
    tenant.jiraSpace ??= randomBytes(6).toString("hex");
    const { resultado } = await this.connectIntegration(tenant, "jira", {
      code: `fake-${scenario}.${tenant.jiraSpace}`,
    });
    if (resultado !== "conectado") throw new Error(`Conexão jira: ${resultado}`);
  }

  private jiraStore(tenant: TenantFixture): FakeJiraSharedStore {
    if (!tenant.jiraSpace) throw new Error("O Jira do tenant não foi conectado por connectJira.");
    return new FakeJiraSharedStore(E2E_FAKE_JIRA_DIR, FAKE_JIRA_SITE.id, tenant.jiraSpace);
  }

  /**
   * Cria ou edita uma tarefa no Jira (fake), como o PO faria. Sem os campos, a tarefa nasce como Story, sem
   * labels, sem responsável e com a descrição vazia; numa tarefa que já existe, só os campos passados mudam.
   */
  jiraIssue(
    tenant: TenantFixture,
    key: string,
    fields: Partial<Omit<TrackerIssue, "id" | "key" | "projectKey" | "url">> = {},
    /** Id da tarefa no Jira, para a que foi gravada direto no banco (`seedIssue` usa o próprio id). */
    externalId?: string,
  ): TrackerIssue {
    const store = this.jiraStore(tenant);
    const current = store.readIssue(key);
    const issue: TrackerIssue = {
      id: current?.id ?? externalId ?? String(100000 + Math.floor(Math.random() * 900000)),
      key,
      projectKey: key.split("-")[0]!,
      issueType: "Story",
      summary: `Tarefa ${key}`,
      description: "",
      status: { id: "10000", name: "A fazer" },
      labels: [],
      priority: null,
      url: `${FAKE_JIRA_SITE.url}/browse/${key}`,
      assignee: null,
      ...current,
      ...fields,
      updatedAt: fields.updatedAt ?? new Date(),
    };
    store.writeIssue(issue);
    return issue;
  }

  jiraComments(tenant: TenantFixture, key: string): FakeJiraComment[] {
    return this.jiraStore(tenant).comments(key);
  }

  /**
   * Entrega de tarefa criada ou editada (feature 010), como o Jira a manda: a tarefa com o status e as
   * labels do momento e, na edição, o `changelog` com os campos alterados (`labels` leva as listas de antes
   * e de depois, separadas por espaço).
   */
  async sendJiraIssueWebhook(
    tenant: TenantFixture,
    issue: TrackerIssue,
    event: { kind: "created" } | { kind: "updated"; changed: string[]; labelsBefore?: string[] },
  ): Promise<{ status: number; deliveryId: string }> {
    const jira = await this.jiraIntegration(tenant);
    const items =
      event.kind === "updated"
        ? event.changed.map((field) =>
            field === "labels"
              ? {
                  field,
                  fromString: (event.labelsBefore ?? []).join(" "),
                  toString: issue.labels.join(" "),
                }
              : { field },
          )
        : undefined;
    return this.sendJiraWebhook(
      jira,
      {
        webhookEvent: event.kind === "created" ? "jira:issue_created" : "jira:issue_updated",
        timestamp: Date.now(),
        issue: {
          id: issue.id,
          key: issue.key,
          fields: { status: { id: issue.status.id }, labels: issue.labels },
        },
        ...(items ? { changelog: { items } } : {}),
      },
      { cloudId: jira.cloudId },
    );
  }

  /** Tarefa da pipeline pela chave (nula se não entrou). */
  async issueByKey(
    tenant: TenantFixture,
    key: string,
  ): Promise<{
    id: string;
    state: string;
    dor_result: string | null;
    dor_missing_fields: string[];
    assignee_user_id: string | null;
  } | null> {
    const rows = await this.asTenant(
      tenant.id,
      (tx) => tx<
        Array<{
          id: string;
          state: string;
          dor_result: string | null;
          dor_missing_fields: string[];
          assignee_user_id: string | null;
        }>
      >`select id, state, dor_result, dor_missing_fields, assignee_user_id
        from issues where external_key = ${key}`,
    );
    return rows[0] ?? null;
  }

  /**
   * Entrega do Jira como o site a mandaria: JWT HS256 com o client secret do app (fake), `iss` = client id
   * e `context.cloudId`, na URL única do app, com os ids do webhook da integração em `matchedWebhookIds`
   * (é por eles e pelo site que a API acha o tenant; ADR-0012). `secret` e `cloudId` trocam a assinatura e
   * o site.
   */
  async sendJiraWebhook(
    jira: { webhookIds: number[] },
    payload: Record<string, unknown>,
    options: { cloudId: string; deliveryId?: string; secret?: string },
  ): Promise<{ status: number; deliveryId: string }> {
    const now = Math.floor(Date.now() / 1000);
    const head = base64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
    const claims = base64url(
      JSON.stringify({
        iss: FAKE_JIRA_CLIENT_ID,
        iat: now,
        exp: now + 900,
        context: { cloudId: options.cloudId },
      }),
    );
    const signature = createHmac("sha256", options.secret ?? FAKE_WEBHOOK_SECRETS.jira)
      .update(`${head}.${claims}`)
      .digest("base64url");
    const deliveryId = options.deliveryId ?? randomUUID();
    const response = await this.request.fetch(`${apiUrl}/webhooks/jira`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${head}.${claims}.${signature}`,
        "x-atlassian-webhook-identifier": deliveryId,
        "content-type": "application/json",
      },
      data: JSON.stringify({ ...payload, matchedWebhookIds: jira.webhookIds }),
      failOnStatusCode: false,
    });
    return { status: response.status(), deliveryId };
  }

  /** Entrega do GitHub App assinada com o segredo do app (fake). */
  async sendGithubWebhook(
    event: string,
    payload: Record<string, unknown>,
    options: { deliveryId?: string; secret?: string } = {},
  ): Promise<{ status: number; deliveryId: string }> {
    const raw = JSON.stringify(payload);
    const signature = createHmac("sha256", options.secret ?? FAKE_WEBHOOK_SECRETS.github)
      .update(raw)
      .digest("hex");
    const deliveryId = options.deliveryId ?? randomUUID();
    const response = await this.request.fetch(`${apiUrl}/webhooks/github`, {
      method: "POST",
      headers: {
        "x-hub-signature-256": `sha256=${signature}`,
        "x-github-event": event,
        "x-github-delivery": deliveryId,
        "content-type": "application/json",
      },
      data: raw,
      failOnStatusCode: false,
    });
    return { status: response.status(), deliveryId };
  }

  // ── Feature 014: o GitHub (fake) do tenant e o PR da tarefa ──

  /** PRs, revisões e heads de um repositório do tenant na pasta compartilhada do fake do GitHub. */
  async githubStore(tenant: TenantFixture, fullName: string): Promise<FakeGithubSharedStore> {
    return new FakeGithubSharedStore(
      E2E_FAKE_JIRA_DIR,
      await this.githubInstallationId(tenant),
      fullName,
    );
  }

  /** O revisor envia uma revisão no PR (fake) e o GitHub entrega o `pull_request_review`. */
  async githubReview(
    tenant: TenantFixture,
    fullName: string,
    number: number,
    review: Pick<FakeReview, "state" | "author" | "body"> & {
      comments?: Array<{ body: string; path?: string; line?: number }>;
    },
  ): Promise<{ status: number; deliveryId: string; review: FakeReview }> {
    const store = await this.githubStore(tenant, fullName);
    const id = String(Date.now()) + String(Math.floor(Math.random() * 1000));
    const submittedAt = new Date().toISOString();
    const saved: FakeReview = {
      id,
      state: review.state,
      author: review.author,
      body: review.body,
      url: `https://github.com/${fullName}/pull/${number}#pullrequestreview-${id}`,
      submittedAt,
      comments: (review.comments ?? []).map((comment, index) => ({
        id: `${id}${index}`,
        author: review.author,
        body: comment.body,
        path: comment.path ?? null,
        line: comment.line ?? null,
        createdAt: submittedAt,
      })),
    };
    store.addReview(number, saved);
    const sent = await this.sendGithubWebhook("pull_request_review", {
      action: "submitted",
      installation: { id: Number(await this.githubInstallationId(tenant)) },
      repository: await this.githubRepositoryPayload(tenant, fullName),
      pull_request: { number },
      review: {
        id: Number(id),
        state: review.state,
        html_url: saved.url,
        submitted_at: submittedAt,
        user: { login: review.author },
      },
    });
    return { ...sent, review: saved };
  }

  /** O PR é fechado (com ou sem merge) ou reaberto no GitHub (fake), e o `pull_request` é entregue. */
  async githubPullRequestEvent(
    tenant: TenantFixture,
    fullName: string,
    number: number,
    action: "merged" | "closed" | "reopened",
  ): Promise<{ status: number; deliveryId: string }> {
    const store = await this.githubStore(tenant, fullName);
    const pulls = store.pullRequests();
    const pull = pulls.find((item) => item.number === number);
    if (!pull) throw new Error(`O PR ${number} de ${fullName} não existe no fake.`);
    pull.state = action === "merged" ? "merged" : action === "closed" ? "closed" : "open";
    store.savePullRequests(pulls);
    return this.sendGithubWebhook("pull_request", {
      action: action === "reopened" ? "reopened" : "closed",
      installation: { id: Number(await this.githubInstallationId(tenant)) },
      repository: await this.githubRepositoryPayload(tenant, fullName),
      pull_request: { number, merged: action === "merged", draft: pull.draft },
    });
  }

  private async githubRepositoryPayload(tenant: TenantFixture, fullName: string) {
    const rows = await this.asTenant(
      tenant.id,
      (tx) => tx<Array<{ external_id: string }>>`select external_id from repositories
        where full_name = ${fullName}`,
    );
    if (!rows[0]) throw new Error(`${fullName} não está vinculado.`);
    return { id: Number(rows[0].external_id), full_name: fullName, default_branch: "main" };
  }

  async pullRequestOf(tenant: TenantFixture, issueId: string): Promise<PullRequestRow | null> {
    const rows = await this.asTenant(
      tenant.id,
      (tx) => tx<
        PullRequestRow[]
      >`select id, number, url, state, head_branch, base_branch, pending_review_login
        from pull_requests where issue_id = ${issueId}`,
    );
    return rows[0] ?? null;
  }

  /**
   * Enfileira o job de timeout de `spec_generating` só para um tenant, na fila do e2e (o worker do e2e sobe
   * sem os jobs agendados). Nome da fila e do job: `packages/domain/src/workflow/jobs.ts`.
   */
  async enqueueSpecTimeout(tenant: TenantFixture): Promise<void> {
    const connection = new Redis(process.env.REDIS_URL || "redis://localhost:6379", {
      maxRetriesPerRequest: null,
    });
    const queue = new Queue("workflow", { connection, prefix: "e2e" });
    try {
      await queue.add(
        "issues.spec_generating.timeout",
        { tenantId: tenant.id },
        { removeOnComplete: true, removeOnFail: true },
      );
    } finally {
      await queue.close();
      connection.disconnect();
    }
  }

  /** Abre o console com a sessão (fake) da pessoa. */
  async signIn(page: Page, person: Person): Promise<void> {
    await page
      .context()
      .addCookies([{ name: FAKE_SESSION_COOKIE, value: person.token, url: appUrl }]);
  }
}
