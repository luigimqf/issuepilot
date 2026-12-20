// Steps de RF-011 (login do CLI, MCP server), feature 007.
// O CLI é o MCP server real, iniciado por stdio (tests/support/mcp-client.ts). O texto que o dev veria fica em
// `world.data.cliOutput`, e "vejo {string}" (autenticacao.steps.ts) o confere quando ele existe.
import { expect, type Page } from "@playwright/test";
import { appUrl } from "../../e2e/urls.js";
import { CliSession } from "../../support/mcp-client.js";
import { Given, PLATFORM_TOKEN, Then, When, type Person, type World } from "./fixtures.js";
import { parseFeedbackCommand, runFeedbackCommand } from "./feedback.shared.js";
import { runApproveCommand, runPrCommand } from "./pr.shared.js";
import { runSpecCommand } from "./spec.shared.js";

const USER_CODE = /[A-Z0-9]{4}-[A-Z0-9]{4}/;
const PENDING_TEXT = "Aguardando a confirmação no console.";
const ANA_EMAIL = "ana@acme.com";

interface AvailableRepo {
  externalId: string;
  fullName: string;
}

/** Dev do cenário: a pessoa já definida ou Ana, Developer no tenant inteiro. */
async function dev(world: World): Promise<Person> {
  world.me ??= await world.addPerson(world.meTenant!, "ana", "developer", undefined, ANA_EMAIL);
  return world.me;
}

/** Sessão de CLI do cenário (uma só), com o token e o remote que os passos anteriores definiram. */
export async function cli(world: World): Promise<CliSession> {
  const existing = world.data.cli as CliSession | undefined;
  if (existing) return existing;
  const session = await CliSession.start({
    remote: world.data.remote as string | undefined,
    token: world.data.cliToken as string | undefined,
    env: world.data.cliEnv as Record<string, string> | undefined,
    pathDirs: world.data.cliPathDirs as string[] | undefined,
    files: world.data.cliFiles as Record<string, string> | undefined,
    commit: world.data.cliCommit as boolean | undefined,
    pushRemote: world.data.cliPushRemote as boolean | undefined,
  });
  world.cleanup.push(() => session.close());
  world.data.cli = session;
  return session;
}

export async function run(world: World, tool: string, args: Record<string, unknown> = {}) {
  const result = await (await cli(world)).call(tool, args);
  world.data.cliOutput = result.text;
  return result.text;
}

/** `login_start`: guarda a instrução e o código que o dev digitaria no console. */
async function startLogin(world: World): Promise<string> {
  await dev(world);
  const output = await run(world, "login_start");
  const code = output.match(USER_CODE)?.[0];
  expect(code, `login_start não devolveu um código: ${output}`).toBeDefined();
  world.data.userCode = code;
  return code!;
}

/** Repete `login_wait` até o login terminar (conectado ou expirado). */
async function waitLogin(world: World): Promise<string> {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const output = await run(world, "login_wait", { timeoutSeconds: 10 });
    if (!output.includes(PENDING_TEXT)) return output;
  }
  throw new Error("O login não terminou: login_wait continua pendente.");
}

async function approveViaApi(world: World, person: Person) {
  const approved = await world.call(
    "POST",
    `/cli/device-authorizations/${world.data.userCode as string}/approve`,
    { token: person.token, body: {} },
  );
  expect(approved.status, JSON.stringify(approved.body)).toBe(204);
}

async function openActivation(world: World, page: Page, code?: string) {
  await world.signIn(page, await dev(world));
  await page.goto(code ? `/cli/ativar?code=${code}` : "/cli/ativar");
  await expect(page.getByRole("heading", { level: 1, name: "Ativar o terminal" })).toBeVisible();
}

async function confirmInConsole(page: Page) {
  await page.getByRole("button", { name: "Confirmar", exact: true }).click();
  await expect(page.getByText("Pronto! Volte ao terminal.", { exact: true })).toBeVisible();
}

export async function loggedInToken(world: World): Promise<string> {
  const issued = await world.issueCliToken(await dev(world));
  world.data.cliToken = issued.token;
  world.data.cliTokenId = issued.id;
  return issued.token;
}

// ── Login ──

// Só comandos do plugin: "rodo \"pnpm …\"" é de RF-026 (plataforma.steps.ts).
When(/^rodo "(\/issue-pilot:[^"]*)"$/, async ({ world }, command: string) => {
  if (command === "/issue-pilot:login") {
    await startLogin(world);
  } else if (command === "/issue-pilot:doc") {
    // Feature 008: o dev já fez login antes de rodar o doc.
    if (!world.data.cliToken) await loggedInToken(world);
    await run(world, "get_config_health");
  } else if (/^\/issue-pilot:(list|show|status)( |$)/.test(command)) {
    // Feature 010: `--status a,b` e `--type a,b` viram listas, como o comando faz. O login é do cenário
    // ("que estou logado no CLI"): sem ele, vale o texto de quem não está conectado.
    const flag = (name: string) => command.match(new RegExp(`--${name} (\\S+)`))?.[1];
    if (command.startsWith("/issue-pilot:list")) {
      const status = flag("status")?.split(",");
      const type = flag("type")?.split(",");
      await run(world, "list_issues", { ...(status ? { status } : {}), ...(type ? { type } : {}) });
    } else {
      const tool = command.startsWith("/issue-pilot:show") ? "get_issue" : "get_issue_status";
      await run(world, tool, { issueKey: flag("id") });
    }
  } else if (command.startsWith("/issue-pilot:spec")) {
    // Feature 011: a escrita da spec é de um modelo; o teste simula o `spec-writer` com as ferramentas reais.
    await runSpecCommand(world, command.match(/--id (\S+)/)?.[1] ?? "PAG-42");
  } else if (command.startsWith("/issue-pilot:feedback")) {
    // Feature 012: aqui só chega a forma sem aspas (`--apply`); as outras são de feedback.steps.ts.
    await runFeedbackCommand(world, parseFeedbackCommand(command));
  } else if (command.startsWith("/issue-pilot:approve")) {
    // Feature 014: no checkpoint 2 o comando segue para o `pr-writer` (simulado), que abre o PR.
    await runApproveCommand(world, command.match(/--id (\S+)/)?.[1]);
  } else if (command.startsWith("/issue-pilot:pr")) {
    await runPrCommand(world, command.match(/--id (\S+)/)?.[1] ?? "PAG-42");
  } else if (command.startsWith("/issue-pilot:dev")) {
    // Feature 013: até a primeira recusa (RF-012); o ciclo completo é de implementacao.steps.ts.
    if (!world.data.cliToken) await loggedInToken(world);
    await run(world, "get_issue_context", { issueKey: command.match(/--id (\S+)/)?.[1] });
  } else {
    throw new Error(`Comando sem ferramenta mapeada no teste: ${command}`);
  }
});

Then("depois que confirmo no console, vejo {string}", async ({ world, page }, text: string) => {
  await openActivation(world, page, world.data.userCode as string);
  await confirmInConsole(page);
  expect(await waitLogin(world)).toContain(text);
});

When("o login termina", async ({ world }) => {
  await startLogin(world);
  await approveViaApi(world, world.me!);
  await waitLogin(world);
});

// ── Vínculo do repositório ──

Given(
  /^que o remote "origin" é "([^"]*)" e "([^"]*)" está vinculado a "([^"]*)"$/,
  async ({ world }, remote: string, fullName: string, project: string) => {
    const tenant = world.meTenant!;
    const admin = tenant.people.admin!.token;
    const { resultado } = await world.connectIntegration(tenant, "github");
    expect(resultado).toBe("conectado");
    const created = await world.call<{ id: string }>("POST", "/projects", {
      token: admin,
      body: { name: project },
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    tenant.projects[project] = created.body.id;
    const listed = await world.call<{ data: AvailableRepo[] }>(
      "GET",
      "/integrations/git/repositories",
      { token: admin },
    );
    const repo = listed.body.data.find((r) => r.fullName === fullName);
    expect(repo, `${fullName} não está na instalação do fake`).toBeDefined();
    const linked = await world.call("POST", `/projects/${created.body.id}/repositories`, {
      token: admin,
      body: { externalId: repo!.externalId },
    });
    expect(linked.status, JSON.stringify(linked.body)).toBe(201);
    world.data.remote = remote;
  },
);

Given(/^que o remote "origin" não está vinculado a nenhum projeto$/, async ({ world }) => {
  world.data.remote = `https://github.com/acme/sem-vinculo-${world.runId}.git`;
});

// ── Mais de um tenant ──

Given("que sou membro de {string} e {string}", async ({ world }, first: string, second: string) => {
  world.meTenant = world.tenants[first]!;
  const me = await dev(world);
  const other = await world.createTenant(second);
  await world.addSamePerson(other, "ana", "developer", me);
  world.data.otherTenant = second;
});

When("confirmo o código no console", async ({ world, page }) => {
  const code = await startLogin(world);
  await openActivation(world, page, code);
});

Then(
  "escolho o tenant antes de confirmar e o token fica ligado ao tenant escolhido",
  async ({ world, page }) => {
    const chosen = world.tenants[world.data.otherTenant as string]!;
    await expect(
      page.getByText("Para qual empresa você quer conectar este terminal?", { exact: true }),
    ).toBeVisible();
    await page.getByRole("radio", { name: chosen.name, exact: true }).check();
    await confirmInConsole(page);
    expect(await waitLogin(world)).toContain(`Conectado a ${chosen.name} como ${ANA_EMAIL}.`);

    const token = (await cli(world)).storedToken();
    expect(token).toBeTruthy();
    const me = await world.call<{ tenant: { id: string } }>("GET", "/me", { token: token! });
    expect(me.status).toBe(200);
    expect(me.body.tenant.id).toBe(chosen.id);
  },
);

// ── Código expirado ou inválido ──

Given("que não confirmei o código em 10 minutos", async ({ world }) => {
  const code = await startLogin(world);
  // O fim do TTL de 10 minutos apaga as chaves do código no Redis; o TTL real é coberto no teste da API.
  await world.expireDeviceCode(code);
  await waitLogin(world);
});

When("informo {string} na tela de ativação", async ({ world, page }, code: string) => {
  await openActivation(world, page);
  await page.getByLabel("Código", { exact: true }).fill(code);
  await page.getByRole("button", { name: "Continuar", exact: true }).click();
});

// ── Verificação comum a todo comando ──

Given("que não estou logado", async ({ world }) => {
  world.data.cliToken = undefined;
});

Given("que revoguei meu token no console", async ({ world, page }) => {
  await loggedInToken(world);
  await world.signIn(page, world.me!);
  await page.goto("/meus-dispositivos");
  const row = page.getByRole("row").filter({ hasText: "notebook-de-teste" });
  await row.getByRole("button", { name: /^Revogar/ }).click();
  await page
    .getByRole("alertdialog", { name: "Revogar dispositivo" })
    .getByRole("button", { name: "Revogar", exact: true })
    .click();
  await expect(row).toHaveCount(0);
});

Given("que o tenant foi suspenso", async ({ world }) => {
  await loggedInToken(world);
  const res = await world.call("PATCH", `/platform/tenants/${world.meTenant!.id}`, {
    token: PLATFORM_TOKEN,
    body: { status: "suspended" },
  });
  expect(res.status).toBe(200);
});

Given("que sou Auditor logado no CLI", async ({ world }) => {
  world.me = await world.addPerson(world.meTenant!, "auditor", "auditor");
  await loggedInToken(world);
});

When("rodo qualquer comando", async ({ world }) => {
  await run(world, "get_rules");
});

// ── Tenant do token ──

Given("um token de {string}", async ({ world }, tenantName: string) => {
  world.meTenant = world.tenants[tenantName]!;
  await loggedInToken(world);
});

// Uma tarefa atribuída ao dev em cada tenant, gravada direto no banco (a importação é testada em RF-015/016).
When("a ferramenta {string} é chamada", async ({ world }, tool: string) => {
  const mine = world.meTenant!;
  const other = await world.createTenant("Globex");
  const stranger = await world.addPerson(other, "gil", "developer");
  for (const [tenant, key, assignee] of [
    [mine, "PAG-42", world.me!],
    [other, "GLX-7", stranger],
  ] as const) {
    const project = await world.call<{ id: string }>("POST", "/projects", {
      token: tenant.people.admin!.token,
      body: { name: "Pagamentos" },
    });
    expect(project.status, JSON.stringify(project.body)).toBe(201);
    await world.seedIssue(tenant, project.body.id, key, "ready", { assigneeUserId: assignee.id });
  }
  await run(world, tool);
});

Then("só tarefas de {string} são retornadas", async ({ world }, tenantName: string) => {
  expect(world.meTenant!.name).toBe(tenantName);
  const output = world.data.cliOutput as string;
  expect(output).toContain("PAG-42");
  expect(output).not.toContain("GLX-7");
});

Given("uma regra e um documento indexado em {string}", async ({ world }, tenantName: string) => {
  const mine = world.meTenant!;
  const other = await world.createTenant(tenantName);
  const titles: Record<string, string> = {};
  for (const tenant of [mine, other]) {
    const title = `Regra exclusiva de ${tenant.name} ${world.runId}`;
    const created = await world.call("POST", "/rules", {
      token: tenant.people.admin!.token,
      body: {
        title,
        description: "Logs não podem conter CPF, e-mail ou telefone.",
        category: "compliance",
        severity: "blocker",
        scopeType: "tenant",
        scopeId: null,
      },
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    titles[tenant.name] = title;
  }
  // O mesmo assunto nos dois tenants, em arquivos de nomes diferentes: a busca de um não pode trazer o do outro.
  await world.indexDocument(mine.people.admin!.token, "guia-api.md");
  await world.indexDocument(other.people.admin!.token, "guia-api-v2.md");
  world.data.ruleTitles = titles;
  world.data.otherTenant = tenantName;
});

When(
  "as ferramentas {string} e {string} são chamadas",
  async ({ world }, first: string, second: string) => {
    expect([first, second]).toEqual(["get_rules", "search_knowledge"]);
    const session = await cli(world);
    const rules = await session.call("get_rules");
    const search = await session.call("search_knowledge", { query: "guia da API" });
    world.data.toolOutputs = { rules, search };
  },
);

Then("nada de {string} é retornado", async ({ world }, tenantName: string) => {
  const titles = world.data.ruleTitles as Record<string, string>;
  const { rules, search } = world.data.toolOutputs as Record<
    "rules" | "search",
    { text: string; isError: boolean }
  >;
  expect(rules.isError, rules.text).toBe(false);
  expect(rules.text).toContain(titles[world.meTenant!.name]!);
  expect(rules.text).not.toContain(titles[tenantName]!);
  expect(search.isError, search.text).toBe(false);
  expect(search.text).toContain("guia-api.md");
  expect(search.text).not.toContain("guia-api-v2.md");
});

/** Confere o texto do CLI; a instrução do login tem o endereço e o código da execução. */
export function expectCliOutput(world: World, text: string): void {
  const output = world.data.cliOutput as string;
  const expected = text.includes("{verificationUri}")
    ? text
        .split("{verificationUri}")
        .join(`${appUrl}/cli/ativar`)
        .split("ABCD-1234")
        .join(world.data.userCode as string)
    : text;
  expect(output).toContain(expected);
}
