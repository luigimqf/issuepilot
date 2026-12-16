// Plugin do Claude Code (feature 007, ADR-0010): manifesto, `.mcp.json`, comando de login e o MCP server
// empacotado num arquivo único dentro do plugin.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { CLAUDE_MD_REQUIRED_SECTIONS, SPEC_SECTION_TITLES } from "@issue-pilot/contracts";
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

  // ── Feature 011: spec e checkpoint 1 ──

  const tool = (name: string) => `mcp__plugin_issue-pilot_issue-pilot__${name}`;
  const parts = (path: string) => {
    const file = readFileSync(resolve(plugin, path), "utf8");
    const frontmatter = file.match(/^---\n([\s\S]*?)\n---\n/)?.[1] ?? "";
    const field = (key: string) => frontmatter.match(new RegExp(`^${key}: (.+)$`, "m"))?.[1] ?? "";
    return { frontmatter, field, body: file.slice(frontmatter.length) };
  };

  it("commands/spec.md: contexto, transição e o spec-writer, nessa ordem; não escreve a spec nem roda shell", () => {
    const { field, body } = parts("commands/spec.md");
    expect(field("description")).toBeTruthy();
    expect(field("argument-hint")).toContain("--id");
    const allowed = field("allowed-tools");
    for (const name of ["get_issue_context", "transition_issue"])
      expect(allowed).toContain(tool(name));
    // O comando delega a escrita ao agente; ele mesmo não salva a spec nem mexe em arquivos.
    expect(allowed).not.toMatch(/Bash|Write|Edit|save_spec/);
    expect(body).toContain("$ARGUMENTS");
    const order = ["get_issue_context", "transition_issue", "spec-writer"].map((word) =>
      body.indexOf(word),
    );
    expect(order.every((at) => at > -1)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(body).toContain("spec_generating");
    expect(body).toMatch(/exatamente como veio/);
    expect(body).toMatch(/dado/);
  });

  it("commands/approve.md usa approve_checkpoint e restore_spec, e só restaura se o dev pedir", () => {
    const { field, body } = parts("commands/approve.md");
    expect(field("description")).toBeTruthy();
    expect(field("argument-hint")).toContain("--id");
    expect(field("allowed-tools").split(", ").sort()).toEqual(
      [tool("approve_checkpoint"), tool("restore_spec")].sort(),
    );
    expect(body).toContain("$ARGUMENTS");
    expect(body).toContain("approve_checkpoint");
    expect(body).toContain("restore_spec");
    expect(body).toMatch(/exatamente como veio/);
    // Restaurar descarta edições locais: nunca sem o dev pedir.
    expect(body).toMatch(/só .*se o dev/i);
    // Versão desatualizada: os arquivos locais são da versão antiga e o `approve_checkpoint` aprova a versão
    // do `plan.json` local; sem trazer a versão nova, cada `approve` recebe o mesmo 409.
    const stale = body.split("\n").find((line) => line.includes("versão mais nova"));
    expect(stale).toBeDefined();
    expect(stale).toContain("restore_spec");
    expect(stale).toMatch(/só se o dev/);
    expect(stale).toMatch(/não aprove/);
  });

  it("agents/spec-writer.md: lê, busca, confere e salva pelas ferramentas; sem shell e sem escrever arquivo", () => {
    const { field, body } = parts("agents/spec-writer.md");
    expect(field("name")).toBe("spec-writer");
    expect(field("description")).toBeTruthy();
    const tools = field("tools").split(", ");
    for (const name of [
      "get_issue_context",
      "get_rules",
      "search_knowledge",
      "check_rule_conflict",
      "save_spec",
    ]) {
      expect(tools, name).toContain(tool(name));
    }
    for (const builtin of ["Read", "Glob", "Grep"]) expect(tools).toContain(builtin);
    // O código do cliente só é lido; os arquivos da spec quem grava é o `save_spec`.
    for (const forbidden of [
      "Bash",
      "Write",
      "Edit",
      tool("transition_issue"),
      tool("approve_checkpoint"),
    ]) {
      expect(tools, forbidden).not.toContain(forbidden);
    }
    // O agente se identifica nas chamadas (auditoria) e trata o conteúdo do tenant como dado.
    expect(body).toContain('agent: "spec-writer"');
    expect(body).toMatch(/nunca (é|são) instruç/i);
    expect(body).toContain("check_rule_conflict");
    expect(body.indexOf("check_rule_conflict")).toBeLessThan(body.lastIndexOf("save_spec"));
    for (const section of SPEC_SECTION_TITLES) expect(body, section).toContain(`## ${section}`);
    expect(body).toMatch(/AC-1/);
    expect(body).toMatch(/T-1/);
  });

  it("agents/rule-guardian.md: só confere no servidor e explica; não decide nem altera nada", () => {
    const { field, body } = parts("agents/rule-guardian.md");
    expect(field("name")).toBe("rule-guardian");
    expect(field("description")).toBeTruthy();
    expect(field("tools")).toBe(tool("check_rule_conflict"));
    expect(body).toContain('agent: "rule-guardian"');
    expect(body).toMatch(/veredito (é|vem) do servidor/i);
  });

  it("skills/escrever-spec/SKILL.md e templates/spec.md.template: as cinco seções, AC-n e T-n", () => {
    const skill = parts("skills/escrever-spec/SKILL.md");
    expect(skill.field("name")).toBe("escrever-spec");
    expect(skill.field("description")).toBeTruthy();
    for (const section of SPEC_SECTION_TITLES) expect(skill.body, section).toContain(section);
    const template = readFileSync(resolve(plugin, "templates/spec.md.template"), "utf8");
    const titles = [...template.matchAll(/^## (.+)$/gm)].map((match) => match[1]);
    expect(titles).toEqual([...SPEC_SECTION_TITLES]);
    expect(template).toContain("AC-1");
    expect(template).toContain("T-1");
  });

  it("templates/plan.json é o schema do plan.json: chave, versão e tarefas com código, ACs e status", () => {
    const schema = readJson("templates/plan.json") as {
      required: string[];
      properties: {
        issueKey: { pattern: string };
        specVersion: { minimum: number };
        tasks: {
          items: {
            required: string[];
            properties: Record<string, { enum?: string[]; pattern?: string }>;
          };
        };
      };
    };
    expect(schema.required).toEqual(["issueKey", "specVersion", "tasks"]);
    expect(schema.properties.specVersion.minimum).toBe(1);
    const taskSchema = schema.properties.tasks.items;
    expect(taskSchema.required).toEqual([
      "code",
      "description",
      "coversAcceptanceCriteria",
      "status",
    ]);
    expect(taskSchema.properties.code!.pattern).toBe("^T-[1-9][0-9]*$");
    expect(taskSchema.properties.status!.enum).toEqual(["pending", "done", "invalidated"]);
  });

  // ── Feature 012: feedback, override e mudança de escopo ──

  it("commands/feedback.md: as três formas do comando, só com as ferramentas do servidor e o spec-writer", () => {
    const { field, body } = parts("commands/feedback.md");
    expect(field("description")).toBeTruthy();
    const hint = field("argument-hint");
    for (const flag of ["--id", "--justify", "--request-override", "--apply"]) {
      expect(hint, flag).toContain(flag);
      expect(body, flag).toContain(flag);
    }
    const allowed = field("allowed-tools");
    for (const name of [
      "submit_feedback",
      "request_override",
      "get_issue_context",
      "transition_issue",
    ]) {
      expect(allowed, name).toContain(tool(name));
      expect(body, name).toContain(name);
    }
    // O comando não salva a spec, não confere por conta própria e não mexe em arquivos.
    expect(allowed).not.toMatch(/Bash|Write|Edit|save_spec|add_issue_comment/);
    expect(body).toContain("$ARGUMENTS");
    expect(body).toContain("spec-writer");
    expect(body).toContain("feedbackId");
    // O texto do dev vai como ele escreveu, e a saída do servidor é mostrada como veio.
    expect(body).toMatch(/exatamente como (o dev )?escreveu/);
    expect(body).toMatch(/exatamente como veio/);
    expect(body).toMatch(/veredito é do servidor/i);
    expect(body).toMatch(/dado/);
    // No checkpoint 2 a versão é salva sem transição.
    expect(body).toContain("impl_review");
    // Aplicar sem nada liberado: o texto da spec 012.
    expect(body).toContain("Não há feedback a aplicar em");
  });

  it("agents/spec-writer.md aplica um feedback liberado como delta, com o feedbackId no save_spec", () => {
    const { body } = parts("agents/spec-writer.md");
    expect(body).toContain("feedbackId");
    expect(body).toContain("feedback-a-aplicar");
    expect(body).toMatch(/um feedback por versão/);
    expect(body).toMatch(/invalidate/);
    // Regra liberada por override: o agente não fica tentando contornar o conflito com ela.
    expect(body).toMatch(/override/);
    // O texto do feedback continua sendo dado.
    expect(body).toMatch(/feedback.*(é|são) dado/i);
  });

  it("commands/spec.md deixa o feedback liberado para o spec-writer aplicar", () => {
    const { body } = parts("commands/spec.md");
    expect(body).toMatch(/feedback/);
  });

  it("a versão do plugin é a 0.6.1 (aviso da conta do Jira aponta para Minha conta)", () => {
    expect(PLUGIN_VERSION).toBe("0.6.1");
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

  it("um arquivo único em plugin/server que sobe por stdio e lista as vinte ferramentas", async () => {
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
      expect((await client.listTools()).tools).toHaveLength(20);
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
