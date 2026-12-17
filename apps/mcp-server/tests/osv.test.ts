// Consulta ao osv.dev (feature 013, P10), sobre respostas reais gravadas em fixtures/osv-api.json (2026-12-17).
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { createOsvClient, OsvUnavailableError, type OsvPackage } from "../src/security/osv.js";
import { fakeOsvFetch, type OsvFixture } from "./fake-osv.js";

const recorded = JSON.parse(
  readFileSync(resolve(import.meta.dirname, "fixtures/osv-api.json"), "utf8"),
) as OsvFixture;

const pkg = (ecosystem: string, name: string, version: string): OsvPackage => ({
  ecosystem,
  name,
  version,
});

function client(fetchImpl: typeof fetch) {
  const waits: number[] = [];
  return {
    waits,
    osv: createOsvClient({ fetch: fetchImpl, sleep: async (ms) => void waits.push(ms) }),
  };
}

describe("createOsvClient", () => {
  it("classificação de cada vulnerabilidade; pacote limpo não devolve nada", async () => {
    const { osv } = client(fakeOsvFetch(recorded));
    const found = await osv.vulnerabilities([
      pkg("npm", "minimist", "1.2.0"),
      pkg("npm", "left-pad", "1.3.0"),
    ]);
    expect(found).toEqual([
      expect.objectContaining({
        name: "minimist",
        ids: ["GHSA-vh95-rmgr-6w4m"],
        level: "moderate",
      }),
      expect.objectContaining({
        name: "minimist",
        ids: ["GHSA-xvch-5gv4-984h"],
        level: "critical",
      }),
    ]);
  });

  it("apelidos contam como uma só, com a classificação de quem a traz", async () => {
    const { osv } = client(fakeOsvFetch(recorded));
    const found = await osv.vulnerabilities([pkg("Go", "golang.org/x/text", "0.3.5")]);
    expect(found.map((item) => [item.ids, item.level])).toEqual([
      [["GHSA-69ch-w2m2-3vjp", "GO-2022-1059"], "high"],
      [["GHSA-ppp9-7jff-5vj2", "GO-2021-0113"], "high"],
      // Sem classificação em nenhum dos registros.
      [["GO-2026-5970"], null],
      [["GO-2026-6629"], null],
    ]);
  });

  it("pacote sem manutenção é só aviso; registro retirado é ignorado", async () => {
    const { osv } = client(fakeOsvFetch(recorded));
    const found = await osv.vulnerabilities([pkg("crates.io", "ansi_term", "0.12.1")]);
    expect(found).toEqual([expect.objectContaining({ level: "unmaintained" })]);

    const withdrawn = structuredClone(recorded);
    for (const vuln of Object.values(withdrawn.vulns)) vuln.withdrawn = "2026-01-01T00:00:00Z";
    const other = client(fakeOsvFetch(withdrawn));
    expect(await other.osv.vulnerabilities([pkg("npm", "minimist", "1.2.0")])).toEqual([]);
  });

  it("mais de 1.000 pacotes vão em lotes; a paginação é seguida", async () => {
    const sizes: number[] = [];
    const many = Array.from({ length: 1_500 }, (_, i) => pkg("npm", `p${i}`, "1.0.0"));
    const fetchImpl: typeof fetch = async (input, init) => {
      if (!String(input).endsWith("/v1/querybatch")) {
        return Response.json({ id: String(input).split("/").at(-1) });
      }
      const { queries } = JSON.parse(String(init!.body)) as {
        queries: Array<{ package: { name: string }; page_token?: string }>;
      };
      sizes.push(queries.length);
      return Response.json({
        results: queries.map((query) => {
          if (query.package.name !== "p1200") return {};
          return query.page_token
            ? { vulns: [{ id: "B-2" }] }
            : { vulns: [{ id: "A-1" }], next_page_token: "mais" };
        }),
      });
    };
    const found = await client(fetchImpl).osv.vulnerabilities(many);
    expect(sizes).toEqual([1_000, 500, 1]);
    expect(found.map((item) => [item.name, item.ids])).toEqual([
      ["p1200", ["A-1"]],
      ["p1200", ["B-2"]],
    ]);
  });

  it("falha passageira: até três tentativas, com espera", async () => {
    let failures = 2;
    const real = fakeOsvFetch(recorded);
    const { osv, waits } = client(async (input, init) => {
      if (failures > 0) {
        failures -= 1;
        if (failures === 1) throw new TypeError("fetch failed");
        return new Response("", { status: 503 });
      }
      return real(input, init);
    });
    expect(await osv.vulnerabilities([pkg("npm", "minimist", "1.2.0")])).toHaveLength(2);
    expect(waits).toHaveLength(2);
  });

  it("identificador sem detalhe (404): conta sem classificação, sem nova tentativa", async () => {
    const { osv, waits } = client(async (input) =>
      String(input).endsWith("/v1/querybatch")
        ? Response.json({ results: [{ vulns: [{ id: "GHSA-sumiu" }] }] })
        : Response.json({ code: 5 }, { status: 404 }),
    );
    expect(await osv.vulnerabilities([pkg("npm", "minimist", "1.2.0")])).toEqual([
      expect.objectContaining({ ids: ["GHSA-sumiu"], level: null }),
    ]);
    expect(waits).toEqual([]);
    // Na consulta em lote, o 404 continua sendo falha.
    const missing = client(async () => new Response("", { status: 404 }));
    await expect(missing.osv.vulnerabilities([pkg("npm", "minimist", "1.2.0")])).rejects.toThrow(
      OsvUnavailableError,
    );
  });

  it("fora do ar, recusa ou resposta estranha: erro próprio, nunca 'sem vulnerabilidades'", async () => {
    const answers: Array<() => Response> = [
      () => new Response("", { status: 503 }),
      () => Response.json({ code: 3 }, { status: 400 }),
      () => new Response("<html>proxy</html>", { status: 200 }),
      () => Response.json({ results: [] }),
    ];
    for (const answer of answers) {
      const { osv } = client(async () => answer());
      await expect(osv.vulnerabilities([pkg("npm", "minimist", "1.2.0")])).rejects.toThrow(
        OsvUnavailableError,
      );
    }
    // Sem pacotes, sem consulta.
    const none = client(async () => Promise.reject(new Error("não deveria chamar")));
    expect(await none.osv.vulnerabilities([])).toEqual([]);
  });
});
