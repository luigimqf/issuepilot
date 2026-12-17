// Verificação de segurança da branch da tarefa (feature 013, P6 e P10), na máquina do dev: segredos nos commits e
// vulnerabilidades nas dependências que a branch mudou. Reprova com segredo ou com vulnerabilidade alta ou crítica
// que a branch introduziu; o que já existia no branch padrão vai só para o relatório.
// O dev não precisa instalar nada: com o gitleaks e o osv-scanner no PATH, eles são usados, porque cobrem mais; sem
// eles, ou se falharem, vale a verificação própria (`security/`). Ao osv.dev vão nomes e versões dos pacotes (e, pelo
// osv-scanner, hashes de arquivos), nunca o código.
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { GATE_LIMITS, GATE_MESSAGES, type GateFinding } from "@issue-pilot/contracts";
import { z } from "zod";
import type { GitWorkspace } from "./git-workspace.js";
import { readDependencyChange, withScanner } from "./security/dependencies.js";
import { OsvUnavailableError, type OsvClient, type OsvLevel } from "./security/osv.js";
import { findSecrets } from "./security/secrets.js";

export interface CommandResult {
  /** Código de saída; nulo se o processo foi encerrado (prazo). */
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Roda um executável do PATH, sem shell; `null` = não está instalado. */
export type CommandRunner = (
  file: string,
  args: readonly string[],
  options: { cwd: string; timeoutMs: number },
) => Promise<CommandResult | null>;

export const runCommand: CommandRunner = (file, args, { cwd, timeoutMs }) =>
  new Promise((resolve) => {
    execFile(
      file,
      [...args],
      { cwd, timeout: timeoutMs, windowsHide: true, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const failure = error as (Error & { code?: number | string }) | null;
        if (failure?.code === "ENOENT") return resolve(null);
        const code = failure ? (typeof failure.code === "number" ? failure.code : null) : 0;
        resolve({ code, stdout, stderr });
      },
    );
  });

export const SCANNERS = {
  gitleaks: { name: "gitleaks" },
  osv: {
    name: "osv-scanner",
    link: "https://google.github.io/osv-scanner/installation/",
  },
} as const;

/** CVSS a partir do qual uma vulnerabilidade introduzida reprova (alta ou crítica). */
export const HIGH_SEVERITY_SCORE = 7;

/** Código de saída pedido ao gitleaks para "há vazamento": o padrão (1) é também o de falha. */
const GITLEAKS_LEAK_EXIT = 10;
/** Saída do osv-scanner quando a pasta não tem nenhum pacote. */
const OSV_NO_PACKAGES_EXIT = 128;
const SCANNER_TIMEOUT_MS = 5 * 60_000;

// ── Leitura das saídas (formatos conferidos com gitleaks 8.30 e osv-scanner 2.7) ──

const gitleaksReport = z.array(
  z.object({
    RuleID: z.string(),
    File: z.string(),
    StartLine: z.number(),
    Commit: z.string(),
  }),
);

/** Só regra, arquivo, linha e commit: o autor e o trecho do relatório não saem daqui. */
export function parseGitleaks(report: string): GateFinding[] {
  return gitleaksReport.parse(JSON.parse(report)).map((leak) => ({
    severity: "critical",
    file: leak.File,
    line: Math.max(1, leak.StartLine),
    message: GATE_MESSAGES.secretFound(leak.Commit.slice(0, 7), leak.RuleID),
  }));
}

export interface Vulnerability {
  name: string;
  version: string;
  ecosystem: string;
  ids: string[];
  /** CVSS, do osv-scanner; nulo se a base de dados não informa. */
  score: number | null;
  /** Classificação do osv.dev, na verificação própria. */
  level?: OsvLevel;
}

const osvReport = z.object({
  results: z
    .array(
      z.object({
        packages: z.array(
          z.object({
            package: z.object({
              name: z.string(),
              version: z.string().default(""),
              ecosystem: z.string().default(""),
            }),
            groups: z
              .array(z.object({ ids: z.array(z.string()), max_severity: z.string().optional() }))
              .default([]),
          }),
        ),
      }),
    )
    .nullable()
    .default([]),
});

export function parseOsv(report: string): Vulnerability[] {
  return (osvReport.parse(JSON.parse(report)).results ?? []).flatMap((result) =>
    result.packages.flatMap(({ package: pkg, groups }) =>
      groups.map((group) => {
        const score = Number.parseFloat(group.max_severity ?? "");
        return {
          name: pkg.name,
          version: pkg.version,
          ecosystem: pkg.ecosystem,
          ids: group.ids,
          score: Number.isFinite(score) ? score : null,
        };
      }),
    ),
  );
}

/** Identidade de uma vulnerabilidade num pacote; a versão fica de fora (atualizar sem resolver não a cria). */
const keysOf = (item: Vulnerability) =>
  item.ids.map((id) => `${item.ecosystem}\0${item.name}\0${id}`);

export function introducedVulnerabilities(
  head: readonly Vulnerability[],
  base: readonly Vulnerability[],
): { introduced: Vulnerability[]; preexisting: Vulnerability[] } {
  const known = new Set(base.flatMap(keysOf));
  const existed = (item: Vulnerability) => keysOf(item).some((key) => known.has(key));
  return {
    introduced: head.filter((item) => !existed(item)),
    preexisting: head.filter(existed),
  };
}

const LEVEL_TEXT: Record<Exclude<OsvLevel, null>, string> = {
  critical: "severidade crítica",
  high: "severidade alta",
  moderate: "severidade média",
  low: "severidade baixa",
  unmaintained: "pacote sem manutenção",
};

/** Sem severidade informada conta como alta (decisão do plano da 013). */
function severityOf({ level, score }: Vulnerability): GateFinding["severity"] {
  if (level === "unmaintained") return "info";
  const high =
    level === undefined
      ? score === null || score >= HIGH_SEVERITY_SCORE
      : level === null || level === "critical" || level === "high";
  return high ? "critical" : "minor";
}

function introducedFinding(item: Vulnerability): GateFinding {
  const rating = item.level ? LEVEL_TEXT[item.level] : item.score && `CVSS ${item.score}`;
  return {
    severity: severityOf(item),
    message: GATE_MESSAGES.introducedVulnerability(
      item.name,
      item.version,
      item.ids.join(", "),
      rating || "sem severidade",
    ),
  };
}

const preexistingFinding = (item: Vulnerability): GateFinding => ({
  severity: "info",
  message: GATE_MESSAGES.preexistingVulnerability(item.name, item.version, item.ids.join(", ")),
});

// ── Execução ──

/** O scanner está instalado e não terminou: vale a verificação própria. */
class ScannerError extends Error {}

const broken = (scanner: { name: string }) =>
  new ScannerError(GATE_MESSAGES.scannerFailed(scanner.name));

export interface SecurityScanResult {
  /** `error`: não deu para verificar tudo (osv.dev fora do ar). */
  result: "passed" | "failed" | "error";
  /** O que impediu a verificação. */
  problems: string[];
  /** O que foi usado e quais arquivos de dependências foram verificados. */
  notes: string[];
  findings: GateFinding[];
}

const SEVERITY_ORDER: ReadonlyArray<GateFinding["severity"]> = [
  "critical",
  "major",
  "minor",
  "info",
];
const severityRank = (finding: GateFinding) => SEVERITY_ORDER.indexOf(finding.severity);
const bySeverity = (a: GateFinding, b: GateFinding) => severityRank(a) - severityRank(b);

const sameFinding = (a: GateFinding, b: GateFinding) =>
  a.message === b.message &&
  (a.file ?? null) === (b.file ?? null) &&
  (a.line ?? null) === (b.line ?? null);

/**
 * Os achados do agente com os da verificação que ele deixou de fora: o aviso ao dev não depende do modelo. No que os
 * dois trazem, vale a severidade mais alta (o agente confirma um possível segredo, mas não rebaixa um achado).
 */
export function withScanFindings(
  findings: readonly GateFinding[],
  scan: Pick<SecurityScanResult, "findings">,
  limit: number,
): GateFinding[] {
  const kept = findings.map((finding) => {
    const found = scan.findings.find((item) => sameFinding(item, finding));
    return found && severityRank(found) < severityRank(finding) ? found : finding;
  });
  const missing = scan.findings.filter((item) => !findings.some((own) => sameFinding(own, item)));
  return missing.length === 0 ? kept : [...kept, ...missing].sort(bySeverity).slice(0, limit);
}

/** O resumo do agente, precedido do que impediu a verificação: o texto da spec não depende do modelo. */
export function withScanProblems(
  summary: string,
  scan: Pick<SecurityScanResult, "problems">,
  limit: number,
): string {
  const missing = scan.problems.filter((problem) => !summary.includes(problem));
  return [...missing, summary].join(" ").slice(0, limit);
}

/** Roda o scanner; se ele não está instalado (`null`) ou falha, roda a verificação própria. */
async function preferScanner<T>(
  label: string,
  scanner: { name: string },
  scan: () => Promise<T | null>,
  own: () => Promise<T>,
): Promise<{ value: T; note: string; scanned: boolean }> {
  let failure = "";
  try {
    const value = await scan();
    if (value !== null) return { value, note: `${label}: ${scanner.name}`, scanned: true };
  } catch (error) {
    if (!(error instanceof ScannerError)) throw error;
    failure = `. ${error.message}`;
  }
  return { value: await own(), note: `${label}: verificação própria${failure}`, scanned: false };
}

export async function runSecurityScan(input: {
  git: GitWorkspace;
  runCommand: CommandRunner;
  osv: OsvClient;
  root: string;
  /** Commit em que a branch saiu do branch padrão. */
  base: string;
}): Promise<SecurityScanResult> {
  const { git, root } = input;
  const reports = await mkdtemp(path.join(tmpdir(), "issue-pilot-scan-"));

  async function gitleaks(): Promise<GateFinding[] | null> {
    const report = path.join(reports, "gitleaks.json");
    const args = [
      "git",
      "--no-banner",
      "--no-color",
      "--redact",
      `--log-opts=${input.base}..HEAD`,
      "--report-format=json",
      `--report-path=${report}`,
      `--exit-code=${GITLEAKS_LEAK_EXIT}`,
      ".",
    ];
    const run = await input.runCommand(SCANNERS.gitleaks.name, args, {
      cwd: root,
      timeoutMs: SCANNER_TIMEOUT_MS,
    });
    if (!run) return null;
    // Com um intervalo de commits inválido, o gitleaks sai com 0 e relatório vazio: só o log traz o erro. Sem
    // esta conferência, uma varredura que não leu nada passaria por aprovada.
    const finished = run.code === 0 || run.code === GITLEAKS_LEAK_EXIT;
    if (!finished || /\b(ERR|FTL)\b/.test(run.stderr)) throw broken(SCANNERS.gitleaks);
    try {
      return parseGitleaks(await readFile(report, "utf8"));
    } catch {
      throw broken(SCANNERS.gitleaks);
    }
  }

  async function osvScanner(dir: string, name: string): Promise<Vulnerability[] | null> {
    const report = path.join(reports, name);
    const args = ["scan", "source", "--recursive", "--format=json", `--output-file=${report}`, "."];
    const run = await input.runCommand(SCANNERS.osv.name, args, {
      cwd: dir,
      timeoutMs: SCANNER_TIMEOUT_MS,
    });
    if (!run) return null;
    if (run.code === OSV_NO_PACKAGES_EXIT) return [];
    // 0: nenhuma vulnerabilidade; 1: há vulnerabilidades.
    if (run.code !== 0 && run.code !== 1) throw broken(SCANNERS.osv);
    try {
      return parseOsv(await readFile(report, "utf8"));
    } catch {
      throw broken(SCANNERS.osv);
    }
  }

  const problems: string[] = [];
  const notes: string[] = [];
  const findings: GateFinding[] = [];

  async function dependencies(): Promise<void> {
    const change = await readDependencyChange(git, root, input.base);
    if ([change.checked, change.notChecked, change.base].every((list) => list.length === 0)) {
      notes.push(GATE_MESSAGES.dependenciesUnchanged);
      return;
    }
    const { value, note, scanned } = await preferScanner(
      "Dependências",
      SCANNERS.osv,
      async () => {
        const head = await osvScanner(root, "osv-head.json");
        if (!head || head.length === 0) return head && { head, base: [] };
        const base = await git.withCheckout(root, input.base, (dir) =>
          osvScanner(dir, "osv-base.json"),
        );
        return { head, base: base ?? [] };
      },
      async (): Promise<{ head: Vulnerability[]; base: Vulnerability[] }> => {
        // Só apagou lockfile: não há o que verificar.
        if (change.head.length === 0) return { head: [], base: [] };
        const both = [...change.head, ...change.base];
        const found = await input.osv.vulnerabilities(both);
        const inSide = (side: typeof change.head) => {
          const keys = new Set(side.map((p) => [p.ecosystem, p.name, p.version].join("\0")));
          return found
            .filter((item) => keys.has([item.ecosystem, item.name, item.version].join("\0")))
            .map((item) => ({ ...item, score: null }));
        };
        return { head: inSide(change.head), base: inSide(change.base) };
      },
    );
    const { introduced, preexisting } = introducedVulnerabilities(value.head, value.base);
    findings.push(...introduced.map(introducedFinding), ...preexisting.map(preexistingFinding));
    const { checked, notChecked } = scanned ? withScanner(change) : change;
    notes.push(note);
    if (checked.length > 0) notes.push(GATE_MESSAGES.dependenciesChecked(shortList(checked)));
    if (notChecked.length > 0) {
      const message = GATE_MESSAGES.dependenciesNotChecked(
        shortList(notChecked),
        SCANNERS.osv.link,
      );
      findings.push({ severity: "minor", message });
    }
  }

  try {
    const secrets = await preferScanner("Segredos", SCANNERS.gitleaks, gitleaks, async () =>
      findSecrets(await git.addedLines(root, input.base)),
    );
    notes.push(secrets.note);
    findings.push(...secrets.value);
    try {
      await dependencies();
    } catch (error) {
      if (!(error instanceof OsvUnavailableError)) throw error;
      problems.push(GATE_MESSAGES.vulnerabilityBaseUnavailable);
    }
  } finally {
    await rm(reports, { recursive: true, force: true }).catch(() => undefined);
  }
  const unique = findings.filter(
    (item, index) => findings.findIndex((other) => sameFinding(other, item)) === index,
  );
  const failed = unique.some((finding) => finding.severity === "critical");
  return {
    result: problems.length > 0 ? "error" : failed ? "failed" : "passed",
    problems,
    notes,
    findings: unique.sort(bySeverity).slice(0, GATE_LIMITS.findings),
  };
}

/** Quantos arquivos um aviso nomeia. */
const FILES_SHOWN = 10;
const shortList = (files: readonly string[]): string[] =>
  files.length > FILES_SHOWN
    ? [...files.slice(0, FILES_SHOWN), `mais ${files.length - FILES_SHOWN}`]
    : [...files];
