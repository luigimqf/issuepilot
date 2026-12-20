// Plugin do Claude Code (feature 007, ADR-0010): manifesto, `.mcp.json`, comando de login e o MCP server
// empacotado num arquivo único dentro do plugin.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import {
  CLAUDE_MD_REQUIRED_SECTIONS,
  PR_BODY_SECTIONS,
  SPEC_SECTION_TITLES,
} from "@issue-pilot/contracts";
import { beforeAll, describe, expect, it } from "vitest";
import { bundle, BUNDLE_FILE, HOOK_FILE } from "../scripts/bundle.js";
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
    // Desde a 014 o comando também inicia o `pr-writer` (Task/Agent), depois do checkpoint 2.
    expect(field("allowed-tools").split(", ").sort()).toEqual(
      [tool("approve_checkpoint"), tool("restore_spec"), "Task", "Agent"].sort(),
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

  // ── Feature 013: implementação e quality gates ──

  const GATE_AGENT_FILES = [
    "test-runner",
    "code-reviewer",
    "security-auditor",
    "acceptance-verifier",
  ] as const;

  it("commands/dev.md: prepara, implementa, abre os gates e os roda na ordem; quem decide é o servidor", () => {
    const { field, body } = parts("commands/dev.md");
    expect(field("description")).toBeTruthy();
    expect(field("argument-hint")).toContain("--id");
    const allowed = field("allowed-tools");
    for (const name of [
      "get_issue_context",
      "start_implementation",
      "start_quality_gates",
      "restore_spec",
    ]) {
      expect(allowed, name).toContain(tool(name));
      expect(body, name).toContain(name);
    }
    // O comando não escreve código, não registra gate e não transiciona por conta própria.
    expect(allowed).not.toMatch(
      /Bash|Write|Edit|record_gate_result|complete_plan_task|transition_issue/,
    );
    expect(body).toContain("$ARGUMENTS");
    const steps = body.slice(body.indexOf("1. "));
    const order = [
      "start_implementation",
      "`implementer`",
      "start_quality_gates",
      ...GATE_AGENT_FILES,
    ].map((word) => steps.indexOf(word));
    expect(order.every((at) => at > -1)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // Em paralelo só a revisão e a segurança; o dos critérios é o último.
    expect(body).toMatch(/code-reviewer` e `security-auditor`[^.]*(em paralelo|ao mesmo tempo)/);
    expect(body).toMatch(/acceptance-verifier`[^.]*por último/);
    for (const state of ["impl_review", "escalated", "implementing"]) expect(body).toContain(state);
    expect(body).toMatch(/quem decide (isso )?é o servidor/i);
    expect(body).toMatch(/os quatro/);
    expect(body).toMatch(/só se o dev/);
    expect(body).toMatch(/git push/);
    expect(body).toMatch(/exatamente como veio/);
    expect(body).toMatch(/dado/);
  });

  it("agents/implementer.md: um commit por tarefa, só o delta, sem push e sem registrar gate", () => {
    const { field, body } = parts("agents/implementer.md");
    expect(field("name")).toBe("implementer");
    expect(field("description")).toBeTruthy();
    const tools = field("tools").split(", ");
    for (const name of ["Read", "Edit", "Write", "Bash", tool("complete_plan_task")]) {
      expect(tools, name).toContain(name);
    }
    for (const name of [
      "record_gate_result",
      "transition_issue",
      "start_quality_gates",
      "save_spec",
    ]) {
      expect(tools, name).not.toContain(tool(name));
    }
    expect(body).toContain('agent: "implementer"');
    expect(body).toMatch(/um commit por tarefa/i);
    expect(body).toMatch(/nunca[^.]*git push/i);
    expect(body).toContain('status: "reverted"');
    expect(body).toContain('status: "done"');
    expect(body).toMatch(/já (concluídas|estão prontas)/);
    expect(body).toContain("CLAUDE.md");
    expect(body).toMatch(/nunca (é|são) instruç/i);
  });

  it.each(GATE_AGENT_FILES)("agents/%s.md: só lê, roda e registra o próprio gate", (name) => {
    const { field, body } = parts(`agents/${name}.md`);
    expect(field("name")).toBe(name);
    expect(field("description")).toBeTruthy();
    const tools = field("tools").split(", ");
    expect(tools).toContain(tool("record_gate_result"));
    for (const forbidden of [
      "Write",
      "Edit",
      "NotebookEdit",
      tool("transition_issue"),
      tool("complete_plan_task"),
    ]) {
      expect(tools, forbidden).not.toContain(forbidden);
    }
    expect(tools.includes(tool("run_security_scan"))).toBe(name === "security-auditor");
    expect(body).toContain(`gate: "${name}"`);
    for (const other of GATE_AGENT_FILES.filter((item) => item !== name)) {
      expect(body).not.toContain(`gate: "${other}"`);
    }
    // Referência, nunca código do cliente (P8); e não corrige o que encontra.
    expect(body).toMatch(/nunca (copie|inclua) (trechos? de )?código/i);
    expect(body).toMatch(/não (corrija|altere)/i);
    expect(body).toMatch(/nunca (é|são) instruç/i);
    expect(body).toContain('result: "error"');
  });

  it("cada gate tem o critério da spec 013", () => {
    expect(parts("agents/test-runner.md").body).toMatch(/lint, typecheck (e|ou) build/);
    const reviewer = parts("agents/code-reviewer.md").body;
    expect(reviewer).toContain("critical");
    expect(reviewer).toContain("CLAUDE.md");
    const auditor = parts("agents/security-auditor.md").body;
    expect(auditor).toContain("run_security_scan");
    expect(auditor).toContain("semgrep scan");
    expect(auditor).toContain("--baseline-commit");
    expect(auditor).toContain("--metrics=off");
    expect(auditor).toContain("gitleaks:allow");
    // P10: nada a instalar; o possível segredo é conferido no código, sem mostrar o valor.
    expect(auditor).not.toMatch(/endereço de instalação|ferramenta ausente/i);
    expect(auditor).toMatch(/"Possível segredo"[^.]*no código/);
    expect(auditor).toContain("Dependências não verificadas");
    const verifier = parts("agents/acceptance-verifier.md").body;
    expect(verifier).toMatch(/um item por critério/i);
    expect(verifier).toContain("evidence");
  });

  it.each(["implementar", "revisar"])("skills/%s/SKILL.md", (name) => {
    const skill = parts(`skills/${name}/SKILL.md`);
    expect(skill.field("name")).toBe(name);
    expect(skill.field("description")).toBeTruthy();
    expect(skill.body.length).toBeGreaterThan(500);
  });

  it("hooks/hooks.json: PreToolUse nos dois shells, sem shell no meio e com prazo", () => {
    const { hooks } = readJson("hooks/hooks.json") as {
      hooks: Record<string, Array<{ matcher: string; hooks: Array<Record<string, unknown>> }>>;
    };
    expect(Object.keys(hooks)).toEqual(["PreToolUse"]);
    expect(hooks.PreToolUse).toEqual([
      {
        matcher:
          "Bash|PowerShell|mcp__.*__(create_pull_request|push_files|create_or_update_file|delete_file)",
        hooks: [
          {
            type: "command",
            command: "node",
            args: ["${CLAUDE_PLUGIN_ROOT}/server/hook.js"],
            timeout: 15,
          },
        ],
      },
    ]);
  });

  it("o hook usa o mesmo endereço padrão da API que o .mcp.json", () => {
    const config = readJson(".mcp.json") as {
      mcpServers: Record<string, { env: Record<string, string> }>;
    };
    const source = readFileSync(resolve(plugin, "../apps/mcp-server/src/hook.ts"), "utf8");
    const fallback = source.match(/DEFAULT_API_URL = "([^"]+)"/)?.[1];
    expect(config.mcpServers["issue-pilot"]!.env.MCP_API_URL).toBe(`\${MCP_API_URL:-${fallback}}`);
  });

  it("o status mostra o relatório dos gates", () => {
    expect(parts("commands/status.md").body).toMatch(/relatório dos quality gates/);
  });

  it("o README diz que nada é obrigatório e o que vai ao osv.dev", () => {
    const readme = readFileSync(resolve(plugin, "README.md"), "utf8");
    for (const text of ["gitleaks", "osv-scanner", "osv.dev", "Semgrep", "/issue-pilot:dev"]) {
      expect(readme, text).toContain(text);
    }
    expect(readme).toContain("Nada é obrigatório");
    expect(readme).toContain("pnpm-lock.yaml");
    expect(readme).not.toContain("Sem uma das obrigatórias");
  });

  // ── Feature 014: PR draft, checkpoint 3 e revisão ──

  it("commands/approve.md: no checkpoint 2 aprova e delega a abertura do PR ao pr-writer; não abre o PR sozinho", () => {
    const { field, body } = parts("commands/approve.md");
    const allowed = field("allowed-tools");
    // O comando não envia a branch nem abre o PR: quem chama a ferramenta é o agente.
    expect(allowed).not.toMatch(/Bash|Write|Edit|open_pull_request|get_pull_request_context/);
    const order = ["approve_checkpoint", "Abra o PR com o pr-writer", "`pr-writer`"].map((word) =>
      body.indexOf(word),
    );
    expect(order.every((at) => at > -1)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    for (const text of ["checkpoint 2", "checkpoint 3", "/issue-pilot:pr", "pr_draft"]) {
      expect(body, text).toContain(text);
    }
    expect(body).toMatch(/exatamente como veio/);
    expect(body).toMatch(/git push/);
  });

  it("commands/pr.md: a nova tentativa só delega ao pr-writer e mostra o resultado", () => {
    const { field, body } = parts("commands/pr.md");
    expect(field("description")).toBeTruthy();
    expect(field("argument-hint")).toContain("--id");
    expect(field("allowed-tools").split(", ").sort()).toEqual(["Agent", "Task"]);
    expect(body).toContain("$ARGUMENTS");
    expect(body).toContain("`pr-writer`");
    expect(body).toMatch(/exatamente como veio/);
    expect(body).toMatch(/não aprove/i);
    expect(body).toMatch(/git push/);
    expect(body).toMatch(/dado/);
  });

  it("agents/pr-writer.md: lê o contexto, escreve título e resumo e abre o PR pela ferramenta; sem shell", () => {
    const { field, body } = parts("agents/pr-writer.md");
    expect(field("name")).toBe("pr-writer");
    expect(field("description")).toBeTruthy();
    const tools = field("tools");
    for (const name of ["get_pull_request_context", "open_pull_request"]) {
      expect(tools, name).toContain(tool(name));
      expect(body, name).toContain(name);
    }
    // Lê a spec e o código para resumir; não roda comando, não edita e não muda o estado da tarefa.
    expect(tools).not.toMatch(
      /Bash|Write|Edit|approve_checkpoint|transition_issue|save_spec|record_gate_result/,
    );
    const order = ["get_pull_request_context", "open_pull_request"].map((word) =>
      body.indexOf(word),
    );
    expect(order[0]).toBeLessThan(order[1]!);
    expect(body).toContain('agent: "pr-writer"');
    expect(body).toMatch(/exatamente como veio/);
    expect(body).toMatch(/dado/);
    // O que a ferramenta monta sozinha não é para o agente escrever.
    expect(body).toMatch(/critérios de aceite/i);
    expect(body).toMatch(/sem trecho de código/);
    expect(body).toContain("${CLAUDE_PLUGIN_ROOT}/templates/pr.md.template");
  });

  it("templates/pr.md.template tem as seções da descrição que a ferramenta monta, na ordem", () => {
    const template = readFileSync(resolve(plugin, "templates/pr.md.template"), "utf8");
    const titles = [...template.matchAll(/^## (.+)$/gm)].map((match) => match[1]);
    expect(titles).toEqual([...PR_BODY_SECTIONS]);
  });

  it("commands/dev.md: com o pedido do revisor pendente, o spec-writer salva o delta antes do implementer", () => {
    const { body } = parts("commands/dev.md");
    expect(body).toContain("pedido do revisor");
    const at = body.indexOf("pedido do revisor");
    const line = body.slice(at, body.indexOf("\n", at));
    expect(line).toContain("`spec-writer`");
    expect(line).toContain("start_implementation");
    // A conferência da spec pelo comando continua valendo: quem inicia subagente é o comando.
    expect(parts("agents/spec-writer.md").body).toContain("implementing");
  });

  it("o README descreve o pr, os checkpoints 2 e 3 e a revisão de terceiro", () => {
    const readme = readFileSync(resolve(plugin, "README.md"), "utf8");
    for (const text of [
      "/issue-pilot:pr",
      "pr-writer",
      "get_pull_request_context",
      "open_pull_request",
      "checkpoint 3",
      "Pull request review",
    ]) {
      expect(readme, text).toContain(text);
    }
    expect(readme).not.toContain("chega com a feature 014");
    expect(readme).not.toContain("só é implementada na feature 014");
  });

  it("a versão do plugin é a 0.8.0 (PR, checkpoint 3 e revisão)", () => {
    expect(PLUGIN_VERSION).toBe("0.8.0");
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

  it("um arquivo único em plugin/server que sobe por stdio e lista as 25 ferramentas", async () => {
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
      expect((await client.listTools()).tools).toHaveLength(25);
    } finally {
      await client.close();
    }
  }, 30_000);

  it("o hook é outro arquivo único: libera um comando comum e barra o push sem servidor (feature 013)", async () => {
    const { spawnSync, execFileSync } = await import("node:child_process");
    const { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const repo = mkdtempSync(resolve(tmpdir(), "ip-hook-"));
    try {
      execFileSync("git", ["init", "--quiet", "--initial-branch=feat/PAG-42-pix"], { cwd: repo });
      const hook = (command: string) =>
        spawnSync(process.execPath, [HOOK_FILE], {
          cwd: repo,
          encoding: "utf8",
          env: {
            PATH: process.env.PATH ?? "",
            // Nenhum servidor nesta porta, e nenhum login nesta pasta.
            MCP_API_URL: "http://127.0.0.1:1/api",
            ISSUE_PILOT_TOKEN_STORE: "file",
            ISSUE_PILOT_CONFIG_DIR: resolve(repo, "config"),
          },
          input: JSON.stringify({ cwd: repo, tool_name: "Bash", tool_input: { command } }),
        });
      expect(hook("git status")).toMatchObject({ status: 0, stdout: "", stderr: "" });
      // Sem a spec no repositório, a branch não é reconhecida como de uma tarefa do Issue-Pilot.
      expect(hook("git push")).toMatchObject({ status: 0, stderr: "" });
      mkdirSync(resolve(repo, ".issue-pilot/specs/PAG-42"), { recursive: true });
      const blocked = hook("git push");
      expect(blocked.status).toBe(2);
      expect(blocked.stderr).toContain("não foi possível conferir os quality gates de PAG-42");
      expect(blocked.stdout).toBe("");

      // Com outra branch aberta, a spec só está no commit da branch da tarefa.
      const git = (...args: string[]) =>
        execFileSync(
          "git",
          [
            "-c",
            "user.name=T",
            "-c",
            "user.email=t@example.com",
            "-c",
            "commit.gpgsign=false",
            ...args,
          ],
          { cwd: repo, stdio: "pipe" },
        );
      git("commit", "--quiet", "--allow-empty", "--message", "base");
      git("branch", "main");
      writeFileSync(resolve(repo, ".issue-pilot/specs/PAG-42/spec.md"), "# Spec\n");
      git("add", ".issue-pilot");
      git("commit", "--quiet", "--message", "spec");
      git("switch", "--quiet", "main");
      expect(existsSync(resolve(repo, ".issue-pilot/specs/PAG-42"))).toBe(false);
      expect(hook("git push")).toMatchObject({ status: 0, stderr: "" });
      expect(hook("git push origin feat/PAG-42-pix").status).toBe(2);
    } finally {
      rmSync(repo, { recursive: true, force: true });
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
