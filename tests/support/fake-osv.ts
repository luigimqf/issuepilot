// osv.dev simulado para o aceite (feature 013, P10): um servidor HTTP local com as respostas reais gravadas em
// apps/mcp-server/tests/fixtures/osv-api.json. O MCP server o usa por OSV_API_URL, aceita só com NODE_ENV=test.
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";

interface Query {
  package: { ecosystem: string; name: string };
  version: string;
}

const recorded = JSON.parse(
  readFileSync(
    resolve(import.meta.dirname, "../../apps/mcp-server/tests/fixtures/osv-api.json"),
    "utf8",
  ),
) as { queries: Query[]; results: unknown[]; vulns: Record<string, unknown> };

const keyOf = (query: Query) =>
  [query.package.ecosystem, query.package.name, query.version].join(" ");

export async function startFakeOsv(): Promise<{ url: string; close(): Promise<void> }> {
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const send = (status: number, body: unknown) => {
        response.writeHead(status, { "content-type": "application/json" });
        response.end(JSON.stringify(body));
      };
      if (request.method === "POST" && request.url === "/v1/querybatch") {
        const { queries } = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
          queries: Query[];
        };
        const known = recorded.queries.map(keyOf);
        return send(200, {
          results: queries.map((query) => recorded.results[known.indexOf(keyOf(query))] ?? {}),
        });
      }
      const vuln = recorded.vulns[request.url?.replace("/v1/vulns/", "") ?? ""];
      return vuln ? send(200, vuln) : send(404, { code: 5, message: "Bug not found." });
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () =>
      new Promise((done) => {
        server.close(() => done());
        server.closeAllConnections();
      }),
  };
}
