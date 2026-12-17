// Cliente da API pública do osv.dev (feature 013, P10): vulnerabilidades conhecidas de cada pacote. Saem da máquina
// do dev só o ecossistema, o nome e a versão dos pacotes; nunca o código. Conferida em 2026-12-17: a consulta em lote
// aceita 1.000 pacotes e devolve só identificadores; a classificação vem no detalhe de cada um.
import { z } from "zod";
import type { LockedPackage } from "./lockfiles.js";

export type OsvPackage = LockedPackage;

/** Classificação da base; nula quando nenhum dos registros equivalentes a traz. */
export type OsvLevel = "critical" | "high" | "moderate" | "low" | "unmaintained" | null;

export interface OsvVulnerability extends OsvPackage {
  /** Registros que descrevem a mesma vulnerabilidade. */
  ids: string[];
  level: OsvLevel;
}

export interface OsvClient {
  /** Lança `OsvUnavailableError` se não der para consultar tudo. */
  vulnerabilities(packages: readonly OsvPackage[]): Promise<OsvVulnerability[]>;
}

export class OsvUnavailableError extends Error {
  constructor() {
    super("osv.dev indisponível.");
    this.name = "OsvUnavailableError";
  }
}

export const OSV_URL = "https://api.osv.dev";
const BATCH_SIZE = 1_000;
const CONCURRENCY = 10;
const ATTEMPTS = 3;
const TIMEOUT_MS = 15_000;
const BACKOFF_MS = 500;

const batchSchema = z.object({
  results: z.array(
    z.object({
      vulns: z.array(z.object({ id: z.string() })).optional(),
      next_page_token: z.string().optional(),
    }),
  ),
});

const vulnerabilitySchema = z.object({
  id: z.string(),
  aliases: z.array(z.string()).nullish(),
  withdrawn: z.string().nullish(),
  severity: z.array(z.unknown()).nullish(),
  database_specific: z.object({ severity: z.unknown().optional() }).nullish(),
  affected: z
    .array(
      z.object({
        database_specific: z.object({ informational: z.unknown().optional() }).nullish(),
      }),
    )
    .nullish(),
});
type OsvRecord = z.infer<typeof vulnerabilitySchema>;

const LEVELS: ReadonlyArray<[Exclude<OsvLevel, null>, RegExp]> = [
  ["critical", /^critical$/i],
  ["high", /^high$/i],
  ["moderate", /^(?:moderate|medium)$/i],
  ["low", /^low$/i],
];

/** A maior classificação do grupo; sem nenhuma, aviso de pacote sem manutenção (RustSec) ou nula. */
function levelOf(group: readonly OsvRecord[]): OsvLevel {
  const labels = group.map((item) => String(item.database_specific?.severity ?? ""));
  const level = LEVELS.find(([, name]) => labels.some((label) => name.test(label)))?.[0];
  if (level) return level;
  const onlyNotice = group.every(
    (item) =>
      !item.severity?.length &&
      item.affected?.some((entry) => entry.database_specific?.informational === "unmaintained"),
  );
  return onlyNotice ? "unmaintained" : null;
}

/** Junta os registros que são apelidos um do outro, direto ou por um apelido em comum (o CVE). */
function groupAliases(records: readonly OsvRecord[]): OsvRecord[][] {
  let groups: Array<{ names: Set<string>; records: OsvRecord[] }> = [];
  for (const record of records) {
    const names = [record.id, ...(record.aliases ?? [])];
    const same = groups.filter((group) => names.some((name) => group.names.has(name)));
    const merged = {
      names: new Set([...same.flatMap((group) => [...group.names]), ...names]),
      records: [...same.flatMap((group) => group.records), record],
    };
    const first = same[0];
    groups = first
      ? groups
          .filter((group) => group === first || !same.includes(group))
          .map((group) => (group === first ? merged : group))
      : [...groups, merged];
  }
  return groups.map((group) => group.records);
}

export function createOsvClient(options: {
  fetch: typeof fetch;
  sleep: (ms: number) => Promise<void>;
  url?: string | undefined;
}): OsvClient {
  const base = options.url ?? OSV_URL;

  /** `null` = a base não conhece o endereço (404); lança se não deu para consultar. */
  async function request<T>(path: string, schema: z.ZodType<T>, body?: unknown): Promise<T | null> {
    for (let attempt = 1; ; attempt += 1) {
      let retry = true;
      try {
        const response = await options.fetch(`${base}${path}`, {
          method: body === undefined ? "GET" : "POST",
          ...(body === undefined
            ? {}
            : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (response.ok) return schema.parse(await response.json());
        if (response.status === 404) return null;
        retry = response.status >= 500 || response.status === 429;
      } catch {
        // Rede, prazo ou corpo que não é o esperado (ex. página de um proxy): tenta de novo.
      }
      if (!retry || attempt === ATTEMPTS) throw new OsvUnavailableError();
      await options.sleep(BACKOFF_MS * 2 ** (attempt - 1));
    }
  }

  /** Identificadores de cada pacote, na ordem recebida. */
  async function idsOf(packages: readonly OsvPackage[]): Promise<string[][]> {
    const ids: string[][] = packages.map(() => []);
    let pending: Array<{ index: number; token?: string }> = packages.map((_, index) => ({ index }));
    while (pending.length > 0) {
      const batch = pending.slice(0, BATCH_SIZE);
      pending = pending.slice(BATCH_SIZE);
      const answer = await request("/v1/querybatch", batchSchema, {
        queries: batch.map(({ index, token }) => {
          const { ecosystem, name, version } = packages[index]!;
          return {
            package: { ecosystem, name },
            version,
            ...(token ? { page_token: token } : {}),
          };
        }),
      });
      // Resposta curta não pode virar "sem vulnerabilidades" nos que faltaram.
      if (answer?.results.length !== batch.length) throw new OsvUnavailableError();
      const { results } = answer;
      const more: typeof pending = [];
      results.forEach((result, position) => {
        const { index } = batch[position]!;
        ids[index]!.push(...(result.vulns ?? []).map((vuln) => vuln.id));
        if (result.next_page_token) more.push({ index, token: result.next_page_token });
      });
      pending = [...pending, ...more];
    }
    return ids;
  }

  async function details(ids: readonly string[]): Promise<Map<string, OsvRecord>> {
    const found = new Map<string, OsvRecord>();
    const queue = [...new Set(ids)];
    const worker = async () => {
      for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
        const path = `/v1/vulns/${encodeURIComponent(id)}`;
        // Sem o detalhe, a vulnerabilidade continua existindo: fica sem classificação, e conta como alta.
        found.set(id, (await request(path, vulnerabilitySchema)) ?? { id });
      }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    return found;
  }

  return {
    async vulnerabilities(packages) {
      if (packages.length === 0) return [];
      const ids = await idsOf(packages);
      const records = await details(ids.flat());
      return packages.flatMap((item, index) => {
        const own = ids[index]!.map((id) => records.get(id)!).filter((record) => !record.withdrawn);
        return groupAliases(own).map((group) => ({
          ecosystem: item.ecosystem,
          name: item.name,
          version: item.version,
          ids: group.map((record) => record.id),
          level: levelOf(group),
        }));
      });
    },
  };
}
