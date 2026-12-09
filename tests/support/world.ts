// Helpers compartilhados pelo aceite (playwright-bdd) e pelo e2e: tenants e pessoas são criados pelos
// fluxos reais — POST /platform/tenants → convite → primeiro login (sessão do adapter fake de identidade).
// Só projetos (API na feature 003) são semeados no banco.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { APIRequestContext, Page } from "@playwright/test";
import { OAUTH_BINDING_COOKIE } from "@issue-pilot/contracts";
import { knowledgeRepo, projectsRepo, type DbClient } from "@issue-pilot/db";
import type { RoleKey } from "@issue-pilot/domain";
import { encodeFakeSessionToken, fakeOrganizationId } from "@issue-pilot/integrations";
import { Redis } from "ioredis";
import type postgres from "postgres";
import { apiUrl, appUrl } from "../e2e/urls.js";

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
    options: { token?: string; body?: unknown } = {},
  ): Promise<ApiResult<T>> {
    const response = await this.request.fetch(`${apiUrl}${path}`, {
      method,
      headers: options.token ? { authorization: `Bearer ${options.token}` } : {},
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
    for (const provider of ["jira", "github"] as const) {
      const { resultado } = await this.connectIntegration(tenant, provider);
      if (resultado !== "conectado") throw new Error(`Conexão ${provider}: ${resultado}`);
    }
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

  /** Abre o console com a sessão (fake) da pessoa. */
  async signIn(page: Page, person: Person): Promise<void> {
    await page
      .context()
      .addCookies([{ name: FAKE_SESSION_COOKIE, value: person.token, url: appUrl }]);
  }
}
