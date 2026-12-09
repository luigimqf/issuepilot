// Steps de RF-012 (saúde da configuração e /issue-pilot:doc), feature 008.
// O CLI é o MCP server real por stdio (cli.steps.ts): "rodo /issue-pilot:doc" chama `get_config_health`.
// "Item" nos cenários é o grupo de checagens; o status do grupo é o pior status dos itens dele.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, type Page } from "@playwright/test";
import {
  CLAUDE_MD_REQUIRED_SECTIONS,
  HEALTH_GROUP_LABELS,
  HEALTH_STATUS_LABELS,
  ISSUE_TYPE_LABELS,
  type HealthCheck,
  type HealthGroup,
  type HealthReport,
} from "@issue-pilot/contracts";
import { FAKE_GITHUB_REPOSITORIES } from "@issue-pilot/integrations";
import { gitOnlyDir } from "../../support/mcp-client.js";
import { cli, loggedInToken, run } from "./cli.steps.js";
import { Given, Then, When, type World } from "./fixtures.js";

/** Versão mínima do plugin na API do e2e (`PLUGIN_MIN_VERSION` em playwright.config.ts). */
const PLUGIN_MIN_VERSION = "0.1.0";
const TEMPLATE_PATH = resolve(import.meta.dirname, "../../../plugin/templates/CLAUDE.md.template");

const SEVERITY: Record<HealthCheck["status"], number> = { ok: 0, warning: 1, missing: 2 };

function groupByLabel(item: string): HealthGroup {
  const found = (Object.entries(HEALTH_GROUP_LABELS) as Array<[HealthGroup, string]>).find(
    ([, label]) => label.startsWith(item),
  );
  expect(found, `grupo "${item}" não existe`).toBeDefined();
  return found![0];
}

/** Pior status entre os itens do grupo, com o rótulo da spec (ok, aviso, faltando). */
function groupStatus(report: HealthReport, item: string): string {
  const group = groupByLabel(item);
  const checks = report.checks.filter((check) => check.group === group);
  expect(checks.length, `nenhum item do grupo ${item} no relatório`).toBeGreaterThan(0);
  const worst = checks.reduce((a, b) => (SEVERITY[b.status] > SEVERITY[a.status] ? b : a));
  return HEALTH_STATUS_LABELS[worst.status];
}

/** Linha do grupo na saída do CLI: "{grupo}: {status}". */
function cliGroupStatus(output: string, item: string): string {
  const label = HEALTH_GROUP_LABELS[groupByLabel(item)];
  const line = output.split(/\r?\n/).find((l) => l.startsWith(`${label}: `));
  expect(line, `grupo "${label}" não está na saída:\n${output}`).toBeDefined();
  return line!.slice(label.length + 2).trim();
}

async function fetchReport(world: World, query: string): Promise<HealthReport> {
  const token = world.meTenant!.people.admin!.token;
  const result = await world.call<HealthReport>("GET", `/config-health${query}`, { token });
  expect(result.status, JSON.stringify(result.body)).toBe(200);
  return result.body;
}

const localClaudeMd = (fullName: string) =>
  FAKE_GITHUB_REPOSITORIES.find((repo) => repo.fullName === fullName)!.claudeMd!;

async function projectWithRepo(
  world: World,
  fullName: string,
  options: Parameters<World["configureProject"]>[1] = {},
) {
  const ids = await world.configureProject(world.meTenant!, { repository: fullName, ...options });
  world.data.projectId = ids.projectId;
  world.data.repositoryId = ids.repositoryId;
  world.data.remote = `git@github.com:${fullName}.git`;
  return ids;
}

// ── Preparação ──

Given(
  "um projeto com integrações, mapeamento, perfil, regras, templates e CLAUDE.md válidos",
  async ({ world }) => {
    await projectWithRepo(world, "acme/payments");
    world.data.cliFiles = { "CLAUDE.md": localClaudeMd("acme/payments") };
  },
);

Given(
  /^que faltam o CLAUDE\.md \(bloqueante\) e um template de "([^"]*)" \(aviso\)$/,
  async ({ world }, type: string) => {
    const templates = ["feature", "bug", "chore", "spike"].filter((t) => t !== type);
    await projectWithRepo(world, "acme/legacy", { templates });
  },
);

Given("que o repositório não tem CLAUDE.md", async ({ world }) => {
  await projectWithRepo(world, "acme/legacy");
});

Given("a regra blocker {string}", async ({ world }, title: string) => {
  const created = await world.call<{ id: string; currentVersion: number }>("POST", "/rules", {
    token: world.meTenant!.people.admin!.token,
    body: {
      title,
      description: "Nenhuma rota exposta fora da rede interna pode responder sem autenticação.",
      category: "security",
      severity: "blocker",
      scopeType: "tenant",
      scopeId: null,
    },
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  world.data.ruleTitle = title;
  world.data.ruleVersion = created.body.currentVersion;
});

Given("um CLAUDE.md que diz {string}", async ({ world }, sentence: string) => {
  // O worker do e2e lê o arquivo do próprio fake de GitHub: o conteúdo é o do repositório fixo.
  expect(localClaudeMd("acme/public-api")).toContain(sentence);
  await projectWithRepo(world, "acme/public-api", { rule: false });
});

Given(
  "o perfil com teste {string} num repositório sem pnpm",
  async ({ world }, command: string) => {
    await projectWithRepo(world, "acme/payments", {
      // Perfil completo, para o grupo só ficar em "aviso" por causa da checagem local. Os outros comandos
      // usam o git, o único executável do PATH reduzido (nenhum deles é executado).
      profile: {
        testCommand: command,
        lintCommand: "git diff --check",
        typecheckCommand: "git status",
        buildCommand: "git --version",
      },
    });
    world.data.cliFiles = { "CLAUDE.md": localClaudeMd("acme/payments") };
    world.data.cliPathDirs = [gitOnlyDir()];
    world.data.cliItemTitle = "Comandos do perfil";
  },
);

Given("um plugin numa versão fora da faixa suportada pela API", async ({ world }) => {
  await projectWithRepo(world, "acme/payments");
  world.data.cliFiles = { "CLAUDE.md": localClaudeMd("acme/payments") };
  world.data.cliEnv = { NODE_ENV: "test", MCP_PLUGIN_VERSION_OVERRIDE: "0.0.1" };
});

Given("o projeto {string} sem comando de teste", async ({ world }, project: string) => {
  await projectWithRepo(world, "acme/payments", { project, profile: { testCommand: null } });
});

Given("que não existe template para {string}", async ({ world }, type: string) => {
  const templates = ["feature", "bug", "chore", "spike"].filter((t) => t !== type);
  await projectWithRepo(world, "acme/payments", { templates });
});

// ── Ações ──

When(/^rodo "\/issue-pilot:doc" e aceito "Gerar rascunho do CLAUDE\.md"$/, async ({ world }) => {
  await loggedInToken(world);
  const report = await run(world, "get_config_health");
  expect(report).toContain(
    "Este repositório não tem CLAUDE.md. Quer que eu gere um rascunho a partir do código?",
  );
  // No Claude Code o modelo do dev preenche o template; aqui vai o próprio template do plugin.
  await run(world, "create_claude_md_draft", { content: readFileSync(TEMPLATE_PATH, "utf8") });
});

When("a Saúde da configuração roda", async ({ world }) => {
  world.data.report = await fetchReport(world, `?projectId=${world.data.projectId as string}`);
});

When("a checagem roda", async ({ world }) => {
  // O job do worker roda depois do vínculo; o aviso aparece quando o achado é gravado.
  await expect
    .poll(
      async () => {
        const report = await fetchReport(world, `?projectId=${world.data.projectId as string}`);
        world.data.report = report;
        return report.checks.find((check) => check.key === "claude_md.rule_conflicts")?.status;
      },
      { timeout: 30_000 },
    )
    .toBe("warning");
});

When(/^chamo GET \/config-health$/, async ({ world }) => {
  await world.call("GET", "/config-health", { token: world.me!.token });
});

// ── Conferência (CLI) ──

Then("vejo todas as checagens como {string}", async ({ world }, status: string) => {
  const output = world.data.cliOutput as string;
  const items = output.split(/\r?\n/).filter((line) => /^\s*\[/.test(line));
  expect(items.length, output).toBeGreaterThan(10);
  for (const line of items) expect(line.trim(), output).toMatch(new RegExp(`^\\[${status}\\] `));
});

Then("a mensagem {string}", async ({ world }, text: string) => {
  expect(world.data.cliOutput as string).toContain(text);
});

Then("o CLAUDE.md aparece antes do template, cada um com o próximo passo", async ({ world }) => {
  const lines = (world.data.cliOutput as string).split(/\r?\n/);
  const claudeMd = lines.findIndex((line) => line.includes("CLAUDE.md presente"));
  const template = lines.findIndex((line) => line.includes("Templates por tipo"));
  expect(claudeMd, lines.join("\n")).toBeGreaterThanOrEqual(0);
  expect(template, lines.join("\n")).toBeGreaterThan(claudeMd);
  expect(lines[claudeMd]).toContain("[faltando] (bloqueante)");
  expect(lines[template]).toContain("[aviso]");
  expect(lines[template]).toContain(ISSUE_TYPE_LABELS.spike);
  for (const index of [claudeMd, template]) {
    expect(lines[index + 1]?.trim(), lines.join("\n")).toMatch(/^Próximo passo: \S/);
  }
});

Then(
  "o arquivo CLAUDE.md é criado com as seções obrigatórias do template, sem commit",
  async ({ world }) => {
    const dir = (await cli(world)).projectDir;
    const file = join(dir, "CLAUDE.md");
    expect(existsSync(file)).toBe(true);
    const content = readFileSync(file, "utf8");
    for (const section of CLAUDE_MD_REQUIRED_SECTIONS) expect(content).toContain(`## ${section}`);
    const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });
    // Fora do índice e sem nenhum commit no repositório.
    expect(git("status", "--porcelain").trim()).toBe("?? CLAUDE.md");
    expect(git("rev-list", "--all", "--count").trim()).toBe("0");
  },
);

Then(
  /^o item "([^"]*)" aparece como "([^"]*)": "([^"]*)"$/,
  async ({ world }, item: string, status: string, message: string) => {
    const output = world.data.cliOutput as string;
    expect(cliGroupStatus(output, item)).toBe(status);
    // A linha inteira do item: status, título e mensagem.
    const title = world.data.cliItemTitle as string;
    const lines = output.split(/\r?\n/).map((line) => line.trim());
    expect(lines, output).toContain(`[${status}] ${title} — ${message}`);
    // É o único item pendente do grupo: sem a checagem local, o grupo estaria ok.
    const group = HEALTH_GROUP_LABELS[groupByLabel(item)];
    const start = lines.indexOf(`${group}: ${status}`);
    const end = lines.indexOf("", start);
    const items = lines.slice(start + 1, end === -1 ? undefined : end);
    expect(
      items.filter((line) => /^\[/.test(line) && !line.startsWith("[ok]")),
      output,
    ).toHaveLength(1);
  },
);

Then("vejo {string} como bloqueante", async ({ world }, text: string) => {
  const expected = text.split("{mínima}").join(PLUGIN_MIN_VERSION);
  const line = (world.data.cliOutput as string).split(/\r?\n/).find((l) => l.includes(expected));
  expect(line, world.data.cliOutput as string).toBeDefined();
  expect(line).toContain("[faltando] (bloqueante)");
});

// ── Conferência (serviço) ──

Then(
  /^o item "([^"]*)" aparece como "([^"]*)" citando a regra e a versão \(vindo de consistency_findings\)$/,
  async ({ world }, item: string, status: string) => {
    const report = world.data.report as HealthReport;
    expect(groupStatus(report, item)).toBe(status);
    const check = report.checks.find((c) => c.key === "claude_md.rule_conflicts")!;
    expect(check.message).toContain(`"${world.data.ruleTitle as string}"`);
    expect(check.message).toContain(`versão ${world.data.ruleVersion as number}`);
    expect(check.blocking).toBe(false);
    const findings = await world.openClaudeMdFindings(world.meTenant!);
    expect(findings).toHaveLength(1);
    expect(findings[0]!.repository_id).toBe(world.data.repositoryId);
  },
);

Then("o item {string} aparece como {string}", async ({ world }, item: string, status: string) => {
  expect(groupStatus(world.data.report as HealthReport, item)).toBe(status);
});

Then(
  "o item {string} aparece como {string} citando {string}",
  async ({ world }, item: string, status: string, cited: string) => {
    const report = world.data.report as HealthReport;
    expect(groupStatus(report, item)).toBe(status);
    const group = groupByLabel(item);
    const pending = report.checks.filter((c) => c.group === group && c.status !== "ok");
    expect(pending.some((c) => c.message.includes(cited))).toBe(true);
  },
);

// ── Console ──

/** "Quando abro "Saúde da configuração"" (o step `abro {string}` está em projetos.steps.ts). */
export async function openHealthScreen(world: World, page: Page): Promise<void> {
  // Há o que mostrar: um projeto com pendências (sem CLAUDE.md e sem template de spike).
  if (!world.data.projectId) {
    const templates = ["feature", "bug", "chore"];
    await projectWithRepo(world, "acme/legacy", { templates });
  }
  await page.goto(`/?projeto=${world.data.projectId as string}`);
  await expect(
    page.getByRole("heading", { level: 1, name: "Saúde da configuração" }),
  ).toBeVisible();
}

Then(
  "vejo as mesmas checagens do serviço, com o botão {string} em cada item pendente",
  async ({ world, page }, button: string) => {
    const result = await world.call<HealthReport>(
      "GET",
      `/config-health?projectId=${world.data.projectId as string}`,
      { token: world.me!.token },
    );
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    const { checks } = result.body;
    expect(checks.some((check) => check.status !== "ok")).toBe(true);
    const items = page.locator("[data-health-check]");
    await expect(items).toHaveCount(checks.length);
    for (const check of checks) {
      const item = page.locator(`[data-health-check="${check.key}"]`).filter({
        hasText: check.title,
      });
      await expect(item.first()).toBeVisible();
      if (check.status === "ok") continue;
      await expect(item.first().getByText(check.message, { exact: true })).toBeVisible();
      // Todo item pendente do console tem para onde ir (só `plugin.version` não tem, e ele não aparece aqui).
      expect(check.resolveUrl, `${check.key} sem resolveUrl`).toBeTruthy();
      const url = new URL(check.resolveUrl!);
      await expect(
        item.first().getByRole("link", { name: new RegExp(`^${button}`) }),
      ).toHaveAttribute("href", `${url.pathname}${url.search}`);
    }
  },
);
