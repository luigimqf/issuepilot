// Helpers compartilhados pelo aceite (playwright-bdd) e pelo e2e: tenants e pessoas são criados pelos
// fluxos reais — POST /platform/tenants → convite → primeiro login (sessão do adapter fake de identidade).
// Só projetos (API na feature 003) são semeados no banco.
import { randomUUID } from "node:crypto";
import type { APIRequestContext, Page } from "@playwright/test";
import { OAUTH_BINDING_COOKIE } from "@issue-pilot/contracts";
import { projectsRepo, type DbClient } from "@issue-pilot/db";
import type { RoleKey } from "@issue-pilot/domain";
import { encodeFakeSessionToken, fakeOrganizationId } from "@issue-pilot/integrations";
import type postgres from "postgres";
import { apiUrl, appUrl } from "../e2e/urls.js";

export const PLATFORM_TOKEN = process.env.PLATFORM_ADMIN_TOKEN ?? "e2e-only-platform-token";
/** Cookie que o console lê no modo IDENTITY_PROVIDER=fake (no lugar da sessão do AuthKit). */
export const FAKE_SESSION_COOKIE = "ip_fake_session";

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

export class World {
  tenants: Record<string, TenantFixture> = {};
  /** Pessoa "eu" do cenário. */
  me?: Person;
  meTenant?: TenantFixture;
  last?: ApiResult<unknown>;
  rows?: Array<Record<string, unknown>>;
  error?: unknown;
  data: Record<string, unknown> = {};

  /** Sufixo por execução: o banco de teste guarda execuções anteriores (slugs são únicos). */
  readonly runId = randomUUID().slice(0, 8);

  constructor(
    readonly request: APIRequestContext,
    readonly db: DbClient,
    readonly sql: postgres.Sql,
  ) {}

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
  ): Promise<Person> {
    const email = `${label}@${tenant.slug}.test`;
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

  /** Abre o console com a sessão (fake) da pessoa. */
  async signIn(page: Page, person: Person): Promise<void> {
    await page
      .context()
      .addCookies([{ name: FAKE_SESSION_COOKIE, value: person.token, url: appUrl }]);
  }
}
