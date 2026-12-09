// Carga da tela Saúde da configuração (spec 008): projetos que a pessoa pode ver e o relatório do escopo.
// Falha em qualquer chamada vira o estado de erro da tela, nunca o erro genérico do Next.
import type { EffectivePermission } from "@issue-pilot/domain";
import { describe, expect, it } from "vitest";
import { loadHealth, type HealthFetcher } from "../app/(console)/inicio/health-loader";

const PAG = "0193a1b2-0000-7000-8000-000000000001";
const CRM = "0193a1b2-0000-7000-8000-000000000002";
const ADMIN: EffectivePermission[] = [{ permission: "config_health.read", projectId: null }];

const ok = <T>(data: T) => ({ ok: true as const, status: 200, data });
const fail = (status: number) => ({
  ok: false as const,
  status,
  error: { code: "INTERNAL_ERROR", message: "Erro inesperado." },
});

function fetcher(routes: Record<string, unknown>, failing: string[] = []) {
  const calls: string[] = [];
  const fetch = (async (path: string) => {
    calls.push(path);
    const route = Object.keys(routes).find((prefix) => path.startsWith(prefix));
    if (!route || failing.some((prefix) => path.startsWith(prefix))) return fail(500);
    return ok(routes[route]);
  }) as HealthFetcher;
  return { fetch, calls };
}

const PROJECTS = {
  data: [
    { id: PAG, name: "Pagamentos", createdAt: "2026-12-01T12:00:00.000Z" },
    { id: CRM, name: "CRM", createdAt: "2026-12-01T12:00:00.000Z" },
  ],
  meta: { total: 2 },
};
const REPORT = { blocking: false, checks: [] };

describe("loadHealth", () => {
  it("projeto da query: pede o relatório do projeto; sem query, o da empresa", async () => {
    const routes = { "/projects": PROJECTS, "/config-health": REPORT };
    const withProject = fetcher(routes);
    expect(await loadHealth(withProject.fetch, ADMIN, { projeto: PAG })).toEqual({
      projects: [
        { id: PAG, name: "Pagamentos" },
        { id: CRM, name: "CRM" },
      ],
      projectId: PAG,
      checks: [],
    });
    expect(withProject.calls.at(-1)).toBe(`/config-health?projectId=${PAG}`);

    const tenant = fetcher(routes);
    expect((await loadHealth(tenant.fetch, ADMIN, {})).projectId).toBeNull();
    expect(tenant.calls.at(-1)).toBe("/config-health");
  });

  it("só entram no seletor os projetos em que a pessoa tem config_health.read", async () => {
    const lead: EffectivePermission[] = [{ permission: "config_health.read", projectId: PAG }];
    const { fetch } = fetcher({ "/projects": PROJECTS, "/config-health": REPORT });
    const loaded = await loadHealth(fetch, lead, { projeto: CRM });
    expect(loaded.projects).toEqual([{ id: PAG, name: "Pagamentos" }]);
    expect(loaded.projectId).toBeNull();
  });

  it("falha ao listar os projetos: estado de erro da tela, sem lançar nem pedir o relatório", async () => {
    const { fetch, calls } = fetcher({ "/projects": PROJECTS, "/config-health": REPORT }, [
      "/projects",
    ]);
    expect(await loadHealth(fetch, ADMIN, { projeto: PAG })).toEqual({
      projects: [],
      projectId: null,
      checks: null,
    });
    expect(calls.some((path) => path.startsWith("/config-health"))).toBe(false);
  });

  it("falha no relatório: o seletor continua, a tela mostra o erro", async () => {
    const { fetch } = fetcher({ "/projects": PROJECTS, "/config-health": REPORT }, [
      "/config-health",
    ]);
    const loaded = await loadHealth(fetch, ADMIN, { projeto: PAG });
    expect(loaded.checks).toBeNull();
    expect(loaded.projectId).toBe(PAG);
    expect(loaded.projects).toHaveLength(2);
  });
});
