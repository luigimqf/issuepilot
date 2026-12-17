// `fetch` simulado do osv.dev sobre as respostas gravadas (fixtures/osv-api.json).
interface Query {
  package: { ecosystem: string; name: string };
  version: string;
}

export interface OsvFixture {
  queries: Query[];
  results: unknown[];
  vulns: Record<string, { withdrawn?: string } & Record<string, unknown>>;
}

const keyOf = (query: Query) =>
  [query.package.ecosystem, query.package.name, query.version].join(" ");

export function fakeOsvFetch(fixture: OsvFixture): typeof fetch {
  const known = fixture.queries.map(keyOf);
  return async (input, init) => {
    const { pathname } = new URL(String(input));
    if (pathname === "/v1/querybatch") {
      const { queries } = JSON.parse(String(init!.body)) as { queries: Query[] };
      return Response.json({
        results: queries.map((query) => fixture.results[known.indexOf(keyOf(query))] ?? {}),
      });
    }
    const vuln = fixture.vulns[pathname.replace("/v1/vulns/", "")];
    return vuln ? Response.json(vuln) : Response.json({ code: 5 }, { status: 404 });
  };
}
