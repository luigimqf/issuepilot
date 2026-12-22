// Carga da tela Auditoria (feature 015): projetos do filtro, a página de eventos e o detalhe aberto. Falha na
// lista vira o estado de erro da tela, nunca o erro genérico do Next.
import type { EffectivePermission } from "@issue-pilot/domain";
import { describe, expect, it } from "vitest";
import { loadAudit, type AuditFetcher } from "../app/(console)/auditoria/audit-loader";

const PAG = "0193a1b2-0000-7000-8000-000000000001";
const CRM = "0193a1b2-0000-7000-8000-000000000002";
const AUDITOR: EffectivePermission[] = [{ permission: "audit.read", projectId: null }];
const LEAD_PAG: EffectivePermission[] = [{ permission: "audit.read", projectId: PAG }];

const ok = <T>(data: T) => ({ ok: true as const, status: 200, data });
const fail = (status: number) => ({
  ok: false as const,
  status,
  error: { code: "INTERNAL_ERROR", message: "Erro inesperado." },
});

function fetcher(routes: Record<string, unknown>, failing: Record<string, number> = {}) {
  const calls: string[] = [];
  const fetch = (async (path: string) => {
    calls.push(path);
    const failed = Object.keys(failing).find((prefix) => path.startsWith(prefix));
    if (failed) return fail(failing[failed]!);
    // A rota mais específica primeiro (`/audit-events/7` antes de `/audit-events`).
    const route = Object.keys(routes)
      .sort((a, b) => b.length - a.length)
      .find((prefix) => path.startsWith(prefix));
    return route ? ok(routes[route]) : fail(500);
  }) as AuditFetcher;
  return { fetch, calls };
}

const PROJECTS = {
  data: [
    { id: PAG, name: "Pagamentos" },
    { id: CRM, name: "CRM" },
  ],
  meta: { total: 2 },
};
const EVENTS = { data: [{ id: "7" }], meta: { page: 1, pageSize: 20, total: 1 } };
const DETAIL = { id: "7", eventType: "gate.recorded" };
const PEOPLE = {
  data: [{ id: "0193a1b2-0000-7000-8000-0000000000aa", name: "Davi Lima", active: true }],
};
const ROUTES = {
  "/projects": PROJECTS,
  "/audit-events": EVENTS,
  "/audit-events/7": DETAIL,
  "/audit-events/actors": PEOPLE,
};

describe("loadAudit", () => {
  it("sem filtro: todos os projetos de quem lê a empresa inteira e a primeira página", async () => {
    const { fetch, calls } = fetcher(ROUTES);
    const loaded = await loadAudit(fetch, AUDITOR, {});
    expect(loaded.projects.map((p) => p.name)).toEqual(["Pagamentos", "CRM"]);
    expect(loaded.list).toEqual({ events: EVENTS.data, total: 1 });
    expect(loaded.people).toEqual(PEOPLE.data);
    expect(loaded.detail).toBeNull();
    expect(loaded.detailFailed).toBe(false);
    expect(calls).toContain("/audit-events?page=1&pageSize=20");
    expect(calls.filter((path) => path.startsWith("/audit-events/"))).toEqual([
      "/audit-events/actors",
    ]);
  });

  it("papel só num projeto: o filtro só oferece esse projeto, e projeto de fora sai da query", async () => {
    const { fetch, calls } = fetcher(ROUTES);
    const loaded = await loadAudit(fetch, LEAD_PAG, { projeto: CRM });
    expect(loaded.projects).toEqual([{ id: PAG, name: "Pagamentos" }]);
    expect(loaded.filters.projectId).toBeNull();
    expect(calls.some((path) => path.includes("projectId"))).toBe(false);
    const own = await loadAudit(fetch, LEAD_PAG, { projeto: PAG });
    expect(own.filters.projectId).toBe(PAG);
  });

  it("com `evento`: traz o detalhe; evento que não existe fecha o painel sem erro", async () => {
    const opened = await loadAudit(fetcher(ROUTES).fetch, AUDITOR, { evento: "7" });
    expect(opened.detail).toEqual(DETAIL);
    const missing = await loadAudit(fetcher(ROUTES, { "/audit-events/9": 404 }).fetch, AUDITOR, {
      evento: "9",
    });
    expect(missing.detail).toBeNull();
    expect(missing.detailFailed).toBe(false);
    expect(missing.filters.eventId).toBeNull();
    const broken = await loadAudit(fetcher(ROUTES, { "/audit-events/7": 500 }).fetch, AUDITOR, {
      evento: "7",
    });
    expect(broken.detail).toBeNull();
    expect(broken.detailFailed).toBe(true);
    expect(broken.list).not.toBeNull();
  });

  it("falha na lista, nas pessoas ou nos projetos: `list` nulo, para a tela mostrar o erro dela", async () => {
    const noPeople = await loadAudit(
      fetcher(ROUTES, { "/audit-events/actors": 500 }).fetch,
      AUDITOR,
      {},
    );
    expect(noPeople.list).toBeNull();
    const noList = await loadAudit(fetcher(ROUTES, { "/audit-events?": 500 }).fetch, AUDITOR, {});
    expect(noList.list).toBeNull();
    const noProjects = await loadAudit(fetcher(ROUTES, { "/projects": 500 }).fetch, AUDITOR, {});
    expect(noProjects.list).toBeNull();
    expect(noProjects.projects).toEqual([]);
  });
});
