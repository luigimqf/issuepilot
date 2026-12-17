// Verificação de segurança (feature 013, P6 e P10): leitura das saídas reais do gitleaks 8.30 e do osv-scanner 2.7
// (tests/fixtures) e a ferramenta `run_security_scan` com um executor e um osv.dev
// simulados.
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { GATE_LIMITS, GATE_MESSAGES } from "@issue-pilot/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type CommandResult,
  type CommandRunner,
  introducedVulnerabilities,
  parseGitleaks,
  parseOsv,
} from "../src/security-scan.js";
import { fakeOsvFetch, type OsvFixture } from "./fake-osv.js";
import { BRANCH, disposeAll, pipelineHarness, planTask } from "./pipeline-harness.js";

// Git de verdade a cada teste: com a máquina ocupada (`pnpm test` roda os pacotes em paralelo), 5 s não bastam.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

afterEach(disposeAll);

const fixture = (name: string) =>
  readFileSync(resolve(import.meta.dirname, "fixtures", name), "utf8");

describe("saída do gitleaks", () => {
  it("cada vazamento vira um achado crítico com arquivo e linha, sem o segredo nem o autor", () => {
    const findings = parseGitleaks(fixture("gitleaks-leak.json"));
    expect(findings).toEqual([
      {
        severity: "critical",
        file: "config.js",
        line: 1,
        message: expect.stringMatching(/^Segredo no commit [0-9a-f]{7} \(github-pat\)\.$/),
      },
    ]);
    expect(parseGitleaks("[]")).toEqual([]);
  });

  it("relatório ilegível não vira 'sem vazamentos'", () => {
    expect(() => parseGitleaks("")).toThrow();
    expect(() => parseGitleaks("{}")).toThrow();
  });
});

describe("saída do osv-scanner", () => {
  it("uma entrada por grupo, com a maior severidade", () => {
    const head = parseOsv(fixture("osv-head.json"));
    expect(head).toHaveLength(6);
    expect(head).toContainEqual({
      name: "minimist",
      version: "1.2.0",
      ecosystem: "npm",
      ids: ["GHSA-xvch-5gv4-984h"],
      score: 9.8,
    });
    expect(parseOsv('{"results":[]}')).toEqual([]);
    expect(() => parseOsv("não é json")).toThrow();
  });

  it("introduzida é a que não existia na base, mesmo se a versão do pacote mudou", () => {
    const head = parseOsv(fixture("osv-head.json"));
    const base = parseOsv(fixture("osv-base.json"));
    const { introduced, preexisting } = introducedVulnerabilities(head, base);
    expect(introduced.map((item) => item.name)).toEqual(["minimist", "minimist"]);
    expect(preexisting.map((item) => item.name)).toEqual(["lodash", "lodash", "lodash", "lodash"]);
    const bumped = base.map((item) => ({ ...item, version: "4.17.19" }));
    expect(introducedVulnerabilities(head, bumped).preexisting).toHaveLength(4);
  });

  it("sem severidade informada, a nota fica nula", () => {
    const data = JSON.parse(fixture("osv-head.json")) as {
      results: Array<{ packages: Array<{ groups: Array<{ max_severity?: string }> }> }>;
    };
    delete data.results[0]!.packages[1]!.groups[0]!.max_severity;
    data.results[0]!.packages[1]!.groups[1]!.max_severity = "";
    const scores = parseOsv(JSON.stringify(data)).filter((item) => item.name === "minimist");
    expect(scores.map((item) => item.score)).toEqual([null, null]);
  });
});

const OK: CommandResult = { code: 0, stdout: "", stderr: "" };
/** Valor da opção `--nome=valor` ou `--nome valor`. */
const option = (args: readonly string[], name: string) => {
  const inline = args.find((arg) => arg.startsWith(`${name}=`));
  return inline ? inline.slice(name.length + 1) : args[args.indexOf(name) + 1]!;
};

/** Executor simulado: escreve os relatórios como as ferramentas reais. `null` = não instalada. */
function scanners(options: {
  gitleaks?: { report?: string; code?: number; stderr?: string } | null;
  osv?: { head?: string; base?: string; code?: number } | null;
}) {
  const runs: Array<{ file: string; args: readonly string[]; cwd: string }> = [];
  const runCommand: CommandRunner = async (file, args, { cwd }) => {
    runs.push({ file, args, cwd });
    if (file === "gitleaks") {
      if (options.gitleaks === null) return null;
      const { report = "[]", code = 0, stderr = "" } = options.gitleaks ?? {};
      writeFileSync(option(args, "--report-path"), report);
      return { ...OK, code, stderr };
    }
    if (options.osv === null) return null;
    const isBase = cwd.includes("issue-pilot-base-");
    const report = isBase ? options.osv?.base : options.osv?.head;
    if (report === undefined) return { ...OK, code: options.osv?.code ?? 128 };
    writeFileSync(option(args, "--output-file"), report);
    return { ...OK, code: options.osv?.code ?? 1 };
  };
  return { runs, runCommand };
}

const recorded = JSON.parse(fixture("osv-api.json")) as OsvFixture;

/** `package-lock.json` com os pacotes dados (`nome@versão`). */
const npmLock = (...packages: string[]) =>
  JSON.stringify({
    lockfileVersion: 3,
    packages: Object.fromEntries([
      ["", { name: "app" }],
      ...packages.map((item) => {
        const split = item.lastIndexOf("@");
        return [`node_modules/${item.slice(0, split)}`, { version: item.slice(split + 1) }];
      }),
    ]),
  });
/** Montado na hora: nenhum token fica escrito no repositório. */
const githubToken = () => ["ghp", randomBytes(18).toString("hex")].join("_");

async function scan(
  options: Parameters<typeof scanners>[0] & {
    /** Arquivos no branch padrão e na branch da tarefa. */
    base?: Record<string, string>;
    branch?: Record<string, string>;
    api?: typeof fetch | null;
    semgrep?: boolean;
  },
) {
  const { runs, runCommand } = scanners(options);
  const api = options.api === undefined ? fakeOsvFetch(recorded) : options.api;
  const h = await pipelineHarness({
    state: "quality_check",
    branchName: BRANCH,
    gateIteration: 1,
    tasks: [planTask("T-1", { status: "done", completedAt: "2026-12-16T12:00:00.000Z" })],
    runCommand,
    findExecutable: async (name) => name === "semgrep" && options.semgrep === true,
    ...(api ? { osv: api } : {}),
  });
  const write = (files: Record<string, string>) => {
    for (const [path, content] of Object.entries(files)) h.write(path, content);
  };
  write(options.base ?? {});
  const base = h.commit("chore: base");
  h.git("switch", "--quiet", "-c", BRANCH);
  write({ "src/pix.ts": "pix\n", ...options.branch });
  h.commit("feat: pix");
  const result = await h.call("run_security_scan");
  expect(result.isError, result.text).toBe(false);
  return { h, base, runs, text: result.text };
}

const NONE = { gitleaks: null, osv: null } as const;
const PASSED = "Resultado das ferramentas: passed";
const FAILED = "Resultado das ferramentas: failed";
const LINK = "https://google.github.io/osv-scanner/installation/";

describe("run_security_scan sem nada instalado (P10)", () => {
  it("nenhum arquivo de dependências mudou: passa sem consultar o osv.dev", async () => {
    const { h, text } = await scan({
      ...NONE,
      base: { "package-lock.json": npmLock("minimist@1.2.0") },
    });
    expect(text).toContain(PASSED);
    expect(text).toContain(GATE_MESSAGES.dependenciesUnchanged);
    expect(text).toContain("Segredos: verificação própria");
    expect(h.osvCalls).toEqual([]);
  });

  it("segredo num commit da branch reprova, mesmo tirado depois, sem mostrar o valor", async () => {
    const token = githubToken();
    const { h, text } = await scan({
      ...NONE,
      branch: { "src/config.ts": `// x\nconst t = "${token}";\n` },
    });
    expect(text).toContain(FAILED);
    expect(text).toMatch(
      /\[critical\] src\/config\.ts:2 Segredo no commit [0-9a-f]{7} \(GitHub\)\./,
    );
    expect(text).not.toContain(token);
    h.write("src/config.ts", "// x\n");
    h.commit("fix: tira o token");
    expect((await h.call("run_security_scan")).text).toContain(FAILED);
  });

  it("possível segredo não reprova: vai para o relatório", async () => {
    const { text } = await scan({
      ...NONE,
      branch: { "a.ts": `const senha = "Xk9${githubToken()}";`.replace("ghp_", "") },
    });
    expect(text).toContain(PASSED);
    expect(text).toMatch(/\[major\] a\.ts:1 Possível segredo no commit/);
  });

  it("vulnerabilidade alta introduzida reprova; a que já existia vai só para o relatório", async () => {
    const novo = await scan({
      ...NONE,
      branch: { "web/package-lock.json": npmLock("minimist@1.2.0", "left-pad@1.3.0") },
    });
    expect(novo.text).toContain(FAILED);
    expect(novo.text).toContain(GATE_MESSAGES.dependenciesChecked(["web/package-lock.json"]));
    expect(novo.text).toContain(
      "[critical] minimist 1.2.0: GHSA-xvch-5gv4-984h (severidade crítica)",
    );
    expect(novo.text).toContain("[minor] minimist 1.2.0: GHSA-vh95-rmgr-6w4m (severidade média)");

    const antigo = await scan({
      ...NONE,
      base: { "package-lock.json": npmLock("minimist@1.2.0") },
      branch: { "package-lock.json": npmLock("minimist@1.2.0", "left-pad@1.3.0") },
    });
    expect(antigo.text).toContain(PASSED);
    expect(antigo.text).toContain(
      `[info] ${GATE_MESSAGES.preexistingVulnerability("minimist", "1.2.0", "GHSA-xvch-5gv4-984h")}`,
    );
  });

  it("lockfile renomeado ou trocado não torna nova a dependência antiga", async () => {
    const { h } = await scan({ ...NONE, base: { "package-lock.json": npmLock("minimist@1.2.0") } });
    h.git("mv", "package-lock.json", "npm-shrinkwrap.json");
    h.commit("chore: renomeia");
    expect((await h.call("run_security_scan")).text).toContain(PASSED);
  });

  it("sem classificação conta como alta; pacote sem manutenção, não", async () => {
    const cargo = (name: string, version: string) =>
      `version = 3\n\n[[package]]\nname = "${name}"\nversion = "${version}"\nsource = "registry+https://x"\n`;
    const notice = await scan({ ...NONE, branch: { "Cargo.lock": cargo("ansi_term", "0.12.1") } });
    expect(notice.text).toContain(PASSED);
    expect(notice.text).toContain(
      "[info] ansi_term 0.12.1: RUSTSEC-2021-0139 (pacote sem manutenção)",
    );
    const go = "module x\n\ngo 1.22\n\nrequire golang.org/x/text v0.3.5\n";
    const unknown = await scan({ ...NONE, branch: { "go.mod": go } });
    expect(unknown.text).toContain(
      "[critical] golang.org/x/text 0.3.5: GO-2026-5970 (sem severidade)",
    );
  });

  it("o que não sabe ler passa com o aviso, nunca em silêncio", async () => {
    const cases: Array<[Record<string, string>, string]> = [
      [{ "pom.xml": "<project/>" }, "pom.xml"],
      [{ "requirements.txt": "flask>=2\n" }, "requirements.txt"],
      [{ "web/package.json": '{"dependencies":{"a":"1"}}' }, "web/package.json"],
      [{ "yarn.lock": "não é um lockfile\n" }, "yarn.lock"],
    ];
    for (const [branch, name] of cases) {
      const { text } = await scan({ ...NONE, branch });
      expect(text, name).toContain(PASSED);
      expect(text, name).toContain(`[minor] ${GATE_MESSAGES.dependenciesNotChecked([name], LINK)}`);
      expect(text, name).not.toContain("Dependências verificadas");
    }
  });

  it("package.json: só conta se as dependências mudaram; com o lockfile junto, não há aviso", async () => {
    const manifest = (deps: object, version = "1") =>
      JSON.stringify({ version, dependencies: deps });
    const onlyVersion = await scan({
      ...NONE,
      base: { "package.json": manifest({ a: "1" }) },
      branch: { "package.json": manifest({ a: "1" }, "2") },
    });
    expect(onlyVersion.text).toContain(GATE_MESSAGES.dependenciesUnchanged);
    const together = await scan({
      ...NONE,
      branch: {
        "apps/web/package.json": manifest({ "left-pad": "1" }),
        "package-lock.json": npmLock("left-pad@1.3.0"),
      },
    });
    expect(together.text).not.toContain("não verificadas");
    // Dependência nova no manifesto e lockfile esquecido.
    const stale = await scan({
      ...NONE,
      base: { "package-lock.json": npmLock("left-pad@1.3.0") },
      branch: { "package.json": manifest({ minimist: "1" }) },
    });
    expect(stale.text).toContain(GATE_MESSAGES.dependenciesNotChecked(["package.json"], LINK));
  });

  it("osv.dev fora do ar: error, sem esconder o segredo já achado", async () => {
    const { text } = await scan({
      ...NONE,
      api: null,
      branch: { "package-lock.json": npmLock("left-pad@1.3.0"), "a.ts": githubToken() },
    });
    expect(text).toContain("Resultado das ferramentas: error");
    expect(text).toContain(GATE_MESSAGES.vulnerabilityBaseUnavailable);
    expect(text).toContain("[critical] a.ts:1");
  });
});

describe("run_security_scan com os scanners instalados", () => {
  const branch = { "package-lock.json": npmLock("left-pad@1.3.0") };

  it("usa os dois, só nos commits da branch e com o segredo redigido, sem consultar o osv.dev", async () => {
    const { h, base, runs, text } = await scan({ branch });
    expect(text).toContain(PASSED);
    expect(text).toContain("Segredos: gitleaks");
    expect(text).toContain("Dependências: osv-scanner");
    const gitleaks = runs.find((run) => run.file === "gitleaks")!;
    expect(gitleaks.args).toContain(`--log-opts=${base}..HEAD`);
    expect(gitleaks.args).toContain("--redact");
    // Sem achado no HEAD, a base nem é varrida. Os relatórios temporários não sobram.
    expect(runs.filter((run) => run.file === "osv-scanner")).toHaveLength(1);
    expect(existsSync(option(gitleaks.args, "--report-path"))).toBe(false);
    expect(h.osvCalls).toEqual([]);
  });

  it("nenhum arquivo de dependências mudou: o osv-scanner nem roda", async () => {
    const { runs, text } = await scan({});
    expect(text).toContain(GATE_MESSAGES.dependenciesUnchanged);
    expect(runs.map((run) => run.file)).toEqual(["gitleaks"]);
  });

  it("segredo num commit da branch: failed", async () => {
    const { text } = await scan({ gitleaks: { report: fixture("gitleaks-leak.json"), code: 10 } });
    expect(text).toContain(FAILED);
    expect(text).toContain("[critical] config.js:1 Segredo no commit");
  });

  it("vulnerabilidade alta introduzida: failed; a que já existia vai só para o relatório", async () => {
    const { text } = await scan({
      branch,
      osv: { head: fixture("osv-head.json"), base: fixture("osv-base.json") },
    });
    expect(text).toContain(FAILED);
    expect(text).toMatch(/\[critical\] minimist 1\.2\.0: GHSA-xvch-5gv4-984h \(CVSS 9\.8\)/);
    // Introduzida, mas média: não reprova.
    expect(text).toMatch(/\[minor\] minimist 1\.2\.0: GHSA-vh95-rmgr-6w4m \(CVSS 5\.6\)/);
    expect(text).toContain(
      `[info] ${GATE_MESSAGES.preexistingVulnerability("lodash", "4.17.20", "GHSA-35jh-r3h4-6jhm")}`,
    );
  });

  it("só o que já existia no branch padrão: passed", async () => {
    const { text } = await scan({
      branch,
      osv: { head: fixture("osv-base.json"), base: fixture("osv-base.json") },
    });
    expect(text).toContain(PASSED);
    expect(text).not.toContain("[critical]");
  });

  it("introduzida sem severidade informada conta como alta", async () => {
    const data = JSON.parse(fixture("osv-head.json")) as {
      results: Array<{ packages: Array<{ groups: Array<{ max_severity: string }> }> }>;
    };
    for (const group of data.results[0]!.packages[1]!.groups) group.max_severity = "";
    const { text } = await scan({
      branch,
      osv: { head: JSON.stringify(data), base: fixture("osv-base.json") },
    });
    expect(text).toContain(FAILED);
    expect(text).toContain("[critical] minimist 1.2.0: GHSA-vh95-rmgr-6w4m (sem severidade)");
  });

  it("o pom.xml é lido pelo osv-scanner; o build.gradle, nem por ele", async () => {
    const { text } = await scan({ branch: { "pom.xml": "<project/>", "app/build.gradle": "x" } });
    expect(text).toContain(GATE_MESSAGES.dependenciesChecked(["pom.xml"]));
    expect(text).toContain(GATE_MESSAGES.dependenciesNotChecked(["app/build.gradle"], LINK));
  });

  it("gitleaks que sai com 0 mas registra erro (intervalo inválido): vale a verificação própria", async () => {
    const { text } = await scan({
      gitleaks: { stderr: "11:21AM ERR [git] fatal: ambiguous argument" },
      branch: { "a.ts": githubToken() },
    });
    expect(text).toContain(FAILED);
    expect(text).toContain(
      `Segredos: verificação própria. ${GATE_MESSAGES.scannerFailed("gitleaks")}`,
    );
  });

  it("osv-scanner com erro geral (127): vale a verificação própria", async () => {
    const { text } = await scan({
      osv: { code: 127 },
      branch: { "package-lock.json": npmLock("minimist@1.2.0") },
    });
    expect(text).toContain(FAILED);
    expect(text).toContain(
      `Dependências: verificação própria. ${GATE_MESSAGES.scannerFailed("osv-scanner")}`,
    );
  });

  it("diz se o Semgrep está instalado", async () => {
    expect((await scan({})).text).toContain("Semgrep: não instalado");
    expect((await scan({ semgrep: true })).text).toContain("Semgrep: instalado");
  });
});

describe("record_gate_result depois da verificação (P10)", () => {
  const record = (h: Awaited<ReturnType<typeof scan>>["h"], over: Record<string, unknown>) =>
    h.call("record_gate_result", {
      gate: "security-auditor",
      summary: "Certo.",
      findings: [],
      ...over,
    });
  const sent = (h: Awaited<ReturnType<typeof scan>>["h"]) =>
    h
      .sent("POST", "/gate-runs")
      .map((seen) => seen.body!.findings as Array<{ severity: string; message: string }>);

  it("acrescenta os achados que o agente deixou de fora, sem repetir nem rebaixar", async () => {
    const { h } = await scan({ ...NONE, branch: { "pom.xml": "<project/>" } });
    await record(h, { result: "passed" });
    const notice = {
      severity: "minor",
      message: GATE_MESSAGES.dependenciesNotChecked(["pom.xml"], LINK),
    };
    expect(sent(h)).toEqual([[notice]]);

    const other = await scan({ ...NONE, branch: { "pom.xml": "<project/>" } });
    const own = {
      severity: "major",
      message: "Entrada sem validação.",
      file: "src/pix.ts",
      line: 1,
    };
    await record(other.h, { result: "passed", findings: [own, { ...notice, severity: "info" }] });
    expect(sent(other.h)).toEqual([[own, notice]]);
  });

  it("possível segredo confirmado pelo agente fica com a severidade mais alta", async () => {
    const { h } = await scan({
      ...NONE,
      branch: { "a.ts": `const senha = "Xk9${randomBytes(8).toString("hex")}";` },
    });
    const commit = h.git("rev-parse", "HEAD").slice(0, 7);
    const message = GATE_MESSAGES.possibleSecret(commit, "credencial no código");
    await record(h, {
      result: "failed",
      findings: [{ severity: "critical", file: "a.ts", line: 1, message }],
    });
    expect(sent(h)).toEqual([[{ severity: "critical", file: "a.ts", line: 1, message }]]);
  });

  it("não registra como aprovado o que a verificação reprovou; commit novo é verificado de novo", async () => {
    const { h } = await scan({ ...NONE, branch: { "a.ts": githubToken() } });
    expect(await record(h, { result: "passed" })).toEqual({
      text: GATE_MESSAGES.scanContradiction("failed"),
      isError: true,
    });
    expect(sent(h)).toEqual([]);
    expect((await record(h, { result: "failed" })).isError).toBe(false);
    h.write("b.ts", "x\n");
    h.commit("fix: b");
    // O commit novo é verificado de novo, e o token continua no histórico da branch.
    expect(await record(h, { result: "passed" })).toEqual({
      text: GATE_MESSAGES.scanContradiction("failed"),
      isError: true,
    });
  });

  it("sem verificação deste commit, ela roda no registro: o gate não passa sem conferir", async () => {
    const { h } = await scan({ ...NONE });
    h.write("b.ts", `${githubToken()}\n`);
    h.commit("feat: b");
    expect(await record(h, { result: "passed" })).toEqual({
      text: GATE_MESSAGES.scanContradiction("failed"),
      isError: true,
    });
    expect((await record(h, { result: "failed" })).isError).toBe(false);
    expect(sent(h)[0]![0]!.severity).toBe("critical");

    const clean = await scan({ ...NONE });
    clean.h.write("pom.xml", "<project/>");
    clean.h.commit("feat: pom");
    expect((await record(clean.h, { result: "passed" })).isError).toBe(false);
    const message = GATE_MESSAGES.dependenciesNotChecked(["pom.xml"], LINK);
    expect(sent(clean.h)).toEqual([[{ severity: "minor", message }]]);
  });

  it("osv.dev fora do ar: só aceita error; reprovado não vira error", async () => {
    const lock = { "package-lock.json": npmLock("lodash@4.17.20") };
    const down = await scan({ ...NONE, branch: lock, api: null });
    for (const result of ["passed", "failed"]) {
      expect(await record(down.h, { result })).toEqual({
        text: GATE_MESSAGES.scanContradiction("error"),
        isError: true,
      });
    }
    // O texto do problema é da ferramenta, mesmo que o agente escreva outra coisa; repetido, não sai duas vezes.
    const problem = GATE_MESSAGES.vulnerabilityBaseUnavailable;
    const recorded = await record(down.h, { result: "error", summary: "osv indisponível" });
    expect(recorded.isError).toBe(false);
    const summaries = (h: typeof down.h) =>
      h.sent("POST", "/gate-runs").map((seen) => seen.body!.summary);
    expect(summaries(down.h)).toEqual([`${problem} osv indisponível`]);
    const copied = await scan({ ...NONE, branch: lock, api: null });
    await record(copied.h, { result: "error", summary: problem });
    expect(summaries(copied.h)).toEqual([problem]);
    const long = await scan({ ...NONE, branch: lock, api: null });
    await record(long.h, { result: "error", summary: "x".repeat(GATE_LIMITS.summary) });
    expect(summaries(long.h)[0]).toHaveLength(GATE_LIMITS.summary);

    const secret = await scan({ ...NONE, branch: { "a.ts": githubToken() } });
    expect(await record(secret.h, { result: "error" })).toEqual({
      text: GATE_MESSAGES.scanContradiction("failed"),
      isError: true,
    });
  });
});
