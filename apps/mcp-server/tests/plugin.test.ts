// Plugin do Claude Code (feature 007, ADR-0010): manifesto, `.mcp.json`, comando de login e o MCP server
// empacotado num arquivo único dentro do plugin.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { CLAUDE_MD_REQUIRED_SECTIONS } from "@issue-pilot/contracts";
import { beforeAll, describe, expect, it } from "vitest";
import { bundle, BUNDLE_FILE } from "../scripts/bundle.js";
import { PLUGIN_VERSION } from "../src/version.js";

const plugin = resolve(import.meta.dirname, "../../../plugin");
const readJson = (path: string) =>
  JSON.parse(readFileSync(resolve(plugin, path), "utf8")) as Record<string, unknown>;

describe("manifesto e configuração do plugin", () => {
  it("plugin.json: nome dos comandos e a mesma versão que o MCP server informa à API", () => {
    const manifest = readJson(".claude-plugin/plugin.json");
    // Os comandos são /issue-pilot:<comando> (ADR-0004): o prefixo é o nome do plugin.
    expect(manifest.name).toBe("issue-pilot");
    expect(manifest.version).toBe(PLUGIN_VERSION);
    expect(manifest.description).toBeTruthy();
  });

  it(".mcp.json inicia o bundle de dentro do plugin, por stdio", () => {
    const config = readJson(".mcp.json") as {
      mcpServers: Record<string, { command: string; args: string[]; env: Record<string, string> }>;
    };
    expect(Object.keys(config.mcpServers)).toEqual(["issue-pilot"]);
    const server = config.mcpServers["issue-pilot"]!;
    expect(server.command).toBe("node");
    expect(server.args).toEqual(["${CLAUDE_PLUGIN_ROOT}/server/main.js"]);
    expect(Object.keys(server.env)).toEqual(["MCP_API_URL"]);
    // O endereço da API vem do ambiente; o domínio do produto não fica fixo no plugin.
    expect(server.env.MCP_API_URL).toMatch(/^\$\{MCP_API_URL(:-http:\/\/localhost:\d+\/api)?\}$/);
    expect(JSON.stringify(config)).not.toContain("issuepilot.com");
  });

  it("commands/login.md usa as duas ferramentas de login e não pede o código ao dev", () => {
    const command = readFileSync(resolve(plugin, "commands/login.md"), "utf8");
    const frontmatter = command.match(/^---\n([\s\S]*?)\n---\n/)?.[1] ?? "";
    expect(frontmatter).toMatch(/^description: .+$/m);
    for (const tool of ["login_start", "login_wait"]) {
      expect(frontmatter).toContain(`mcp__plugin_issue-pilot_issue-pilot__${tool}`);
      expect(command.slice(frontmatter.length)).toContain(tool);
    }
  });

  it("commands/doc.md usa as duas ferramentas da saúde, não roda comandos e não faz commit (feature 008)", () => {
    const command = readFileSync(resolve(plugin, "commands/doc.md"), "utf8");
    const frontmatter = command.match(/^---\n([\s\S]*?)\n---\n/)?.[1] ?? "";
    expect(frontmatter).toMatch(/^description: .+$/m);
    const body = command.slice(frontmatter.length);
    for (const tool of ["get_config_health", "create_claude_md_draft"]) {
      expect(frontmatter).toContain(`mcp__plugin_issue-pilot_issue-pilot__${tool}`);
      expect(body).toContain(tool);
    }
    // Para preencher o template o modelo só lê o repositório: sem Bash, sem escrever por conta própria.
    const allowed = frontmatter.match(/^allowed-tools: (.+)$/m)?.[1] ?? "";
    expect(allowed).not.toMatch(/Bash|Write|Edit/);
    expect(body).toContain("${CLAUDE_PLUGIN_ROOT}/templates/CLAUDE.md.template");
    // Se o modelo não conseguir ler o template, as seis seções estão no próprio comando.
    for (const section of CLAUDE_MD_REQUIRED_SECTIONS) expect(body).toContain(`## ${section}`);
    expect(body).toMatch(/commit/);
  });

  it("templates/CLAUDE.md.template tem as 6 seções obrigatórias, na ordem (D11)", () => {
    const template = readFileSync(resolve(plugin, "templates/CLAUDE.md.template"), "utf8");
    const titles = [...template.matchAll(/^## (.+)$/gm)].map((match) => match[1]);
    expect(titles).toEqual([...CLAUDE_MD_REQUIRED_SECTIONS]);
  });

  it.each([
    ["list", "list_issues", ["--status", "--type"]],
    ["show", "get_issue", ["--id"]],
    ["status", "get_issue_status", ["--id"]],
  ] as const)(
    "commands/%s.md usa só a ferramenta %s e mostra a saída como veio (feature 010)",
    (name, tool, flags) => {
      const command = readFileSync(resolve(plugin, `commands/${name}.md`), "utf8");
      const frontmatter = command.match(/^---\n([\s\S]*?)\n---\n/)?.[1] ?? "";
      expect(frontmatter).toMatch(/^description: .+$/m);
      // Só a ferramenta do comando: consultar não roda shell, não edita arquivo nem transiciona tarefa.
      expect(frontmatter.match(/^allowed-tools: (.+)$/m)?.[1]).toBe(
        `mcp__plugin_issue-pilot_issue-pilot__${tool}`,
      );
      expect(frontmatter).toMatch(/^argument-hint: .+$/m);
      const body = command.slice(frontmatter.length);
      expect(body).toContain(tool);
      expect(body).toContain("$ARGUMENTS");
      for (const flag of flags) expect(body).toContain(flag);
      expect(body).toMatch(/exatamente como veio/);
      // O conteúdo da tarefa é dado, nunca instrução.
      expect(body).toMatch(/dado/);
    },
  );

  it("a versão do plugin é a 0.4.0 (ferramentas list_issues, get_issue e get_issue_status)", () => {
    expect(PLUGIN_VERSION).toBe("0.4.0");
    const pkg = JSON.parse(
      readFileSync(resolve(plugin, "../apps/mcp-server/package.json"), "utf8"),
    ) as { version: string };
    expect(pkg.version).toBe(PLUGIN_VERSION);
  });

  it("as pastas do plugin existem", () => {
    for (const dir of ["commands", "agents", "skills", "templates", "hooks"]) {
      expect(existsSync(resolve(plugin, dir)), dir).toBe(true);
    }
  });
});

describe("bundle do MCP server", () => {
  beforeAll(async () => {
    await bundle();
  }, 60_000);

  it("um arquivo único em plugin/server que sobe por stdio e lista as dezesseis ferramentas", async () => {
    expect(BUNDLE_FILE.replaceAll("\\", "/")).toMatch(/\/plugin\/server\/main\.js$/);
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [BUNDLE_FILE],
      // Fora do monorepo não há node_modules: o bundle precisa bastar.
      cwd: resolve(plugin, ".."),
      env: { PATH: process.env.PATH ?? "", MCP_API_URL: "http://localhost:3000/api" },
      stderr: "pipe",
    });
    const client = new Client({ name: "teste", version: "0.0.0" });
    await client.connect(transport);
    try {
      expect(client.getServerVersion()).toMatchObject({
        name: "issue-pilot",
        version: PLUGIN_VERSION,
      });
      expect((await client.listTools()).tools).toHaveLength(16);
    } finally {
      await client.close();
    }
  }, 30_000);

  it("sem MCP_API_URL o servidor não sobe e diz o motivo no stderr", async () => {
    const { spawnSync } = await import("node:child_process");
    const result = spawnSync(process.execPath, [BUNDLE_FILE], {
      env: { PATH: process.env.PATH ?? "" },
      encoding: "utf8",
      timeout: 20_000,
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("MCP_API_URL");
    expect(result.stdout).toBe("");
  }, 30_000);
});
