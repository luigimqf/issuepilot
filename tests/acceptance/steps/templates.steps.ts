// Steps de RF-008 (templates de tarefa), feature 004.
// Os cenários que não declaram papel rodam como PO.
import { expect, type Locator, type Page } from "@playwright/test";
import { ISSUE_TYPE_LABELS, type IssueType } from "@issue-pilot/contracts";
import { Given, Then, When, type World } from "./fixtures.js";

interface TemplateBody {
  id: string;
  issueType: IssueType;
  version: number;
  fields: Array<{ key: string; label: string; required: boolean }>;
}

interface FieldSeed {
  label: string;
  required?: boolean;
  help?: string;
  example?: string;
}

/** Chave a partir do rótulo, como a tela sugere: minúsculas, sem acentos, com `_`. */
export const keyFromLabel = (label: string) =>
  label
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");

const typeLabel = (type: string) => ISSUE_TYPE_LABELS[type as IssueType];

/** Pessoa que age na tela: a do cenário ou, sem ela, um PO. */
async function actor(world: World, page: Page) {
  if (!world.me) {
    world.me = await world.addPerson(world.meTenant!, "po", "po");
    await world.signIn(page, world.me);
  }
  return world.me;
}

async function createTemplateViaApi(world: World, type: string, fields: FieldSeed[]) {
  const created = await world.call<TemplateBody>("POST", "/issue-templates", {
    token: world.meTenant!.people.admin!.token,
    body: {
      issueType: type,
      fields: fields.map((f) => ({
        key: keyFromLabel(f.label),
        label: f.label,
        required: f.required ?? true,
        help: f.help ?? null,
        example: f.example ?? null,
      })),
    },
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  world.data.templateType = type;
  return created.body;
}

async function tenantTemplate(world: World, type: string): Promise<TemplateBody | undefined> {
  const listed = await world.call<{ data: TemplateBody[] }>("GET", "/issue-templates", {
    token: world.meTenant!.people.admin!.token,
  });
  expect(listed.status, JSON.stringify(listed.body)).toBe(200);
  return listed.body.data.find((t) => t.issueType === type);
}

async function openTemplates(page: Page) {
  await page.goto("/templates-de-tarefa");
  await expect(page.getByRole("heading", { level: 1, name: "Templates de tarefa" })).toBeVisible();
}

const templateCard = (page: Page, type: string) =>
  page.getByRole("region", { name: typeLabel(type), exact: true });

async function openNewTemplate(page: Page, type: string): Promise<Locator> {
  await openTemplates(page);
  await page.getByRole("button", { name: "Novo template" }).first().click();
  const dialog = page.getByRole("dialog", { name: "Novo template" });
  await dialog.getByLabel("Tipo de tarefa").selectOption({ label: typeLabel(type) });
  return dialog;
}

async function addField(dialog: Locator, label: string, options: { key?: string } = {}) {
  await dialog.getByRole("button", { name: "Adicionar campo" }).click();
  const field = dialog.getByRole("group", { name: /^Campo \d+$/ }).last();
  await field.getByLabel("Rótulo", { exact: true }).fill(label);
  if (options.key) await field.getByLabel("Chave", { exact: true }).fill(options.key);
  return field;
}

const save = (dialog: Locator) => dialog.getByRole("button", { name: "Salvar template" }).click();

/** "clico em {string}" (step compartilhado com Integrações) na tela de templates. */
export async function clickInTemplates(world: World, page: Page, button: string) {
  await actor(world, page);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await openTemplates(page);
  await templateCard(page, world.data.templateType as string)
    .getByRole("button", { name: button })
    .click();
}

When(
  "crio o template {string} com os campos obrigatórios {string}, {string} e {string}",
  async ({ world, page }, type: string, a: string, b: string, c: string) => {
    await actor(world, page);
    const dialog = await openNewTemplate(page, type);
    for (const label of [a, b, c]) {
      const field = await addField(dialog, label);
      await field.getByLabel("Obrigatório").check();
    }
    await save(dialog);
    world.data.templateType = type;
  },
);

Then("o template fica na versão {int}", async ({ world, page }, version: number) => {
  const type = world.data.templateType as string;
  await expect(templateCard(page, type).getByText(`Versão ${version}`)).toBeVisible();
  expect((await tenantTemplate(world, type))?.version).toBe(version);
});

Given("o template {string} na versão {int}", async ({ world }, type: string, version: number) => {
  const created = await createTemplateViaApi(world, type, [
    { label: "Passos para reproduzir" },
    { label: "Ambiente", required: false },
  ]);
  expect(created.version).toBe(version);
});

When("torno {string} obrigatório", async ({ world, page }, label: string) => {
  await actor(world, page);
  const type = world.data.templateType as string;
  await openTemplates(page);
  await templateCard(page, type).getByRole("button", { name: "Editar" }).click();
  const dialog = page.getByRole("dialog", { name: `Editar template de ${typeLabel(type)}` });
  const field = dialog
    .getByRole("group", { name: /^Campo \d+$/ })
    .filter({ has: page.locator(`input[value="${label}"]`) });
  await field.getByLabel("Obrigatório").check();
  await save(dialog);
  await expect(dialog).toBeHidden();
});

Then("o template passa para a versão {int}", async ({ world, page }, version: number) => {
  const type = world.data.templateType as string;
  await expect(templateCard(page, type).getByText(`Versão ${version}`)).toBeVisible();
  const template = await tenantTemplate(world, type);
  expect(template?.version).toBe(version);
  expect(template?.fields.find((f) => f.label === "Ambiente")?.required).toBe(true);
});

When("tento salvar um template sem nenhum campo", async ({ world, page }) => {
  await actor(world, page);
  const dialog = await openNewTemplate(page, "feature");
  await expect(dialog.getByRole("group", { name: /^Campo \d+$/ })).toHaveCount(0);
  await save(dialog);
});

When("adiciono dois campos com a chave {string}", async ({ world, page }, key: string) => {
  await actor(world, page);
  const dialog = await openNewTemplate(page, "feature");
  await addField(dialog, "Critérios de aceite", { key });
  await addField(dialog, "Critérios de aceite (QA)", { key });
  await save(dialog);
});

Given("um template {string} no tenant", async ({ world }, type: string) => {
  await createTemplateViaApi(world, type, [{ label: "Passos para reproduzir" }]);
});

When("crio outro template {string} no tenant", async ({ world, page }, type: string) => {
  await actor(world, page);
  const dialog = await openNewTemplate(page, type);
  await addField(dialog, "Resultado esperado");
  await save(dialog);
});

Given(
  "o template {string} com os campos {string} e {string}",
  async ({ world }, type: string, a: string, b: string) => {
    await createTemplateViaApi(world, type, [
      { label: a, help: "Descreva o caminho até o erro.", example: "1. Abrir o extrato." },
      { label: b },
    ]);
  },
);

Then(
  "o texto copiado tem as seções {string} e {string}",
  async ({ page }, first: string, second: string) => {
    // Como texto: o tsconfig da raiz não inclui os tipos do DOM.
    const copied = (await page.evaluate("navigator.clipboard.readText()")) as string;
    // A área de transferência do Windows devolve as quebras como CRLF.
    const lines = copied.split(/\r?\n/);
    expect(lines).toContain(first);
    expect(lines).toContain(second);
    expect(lines.indexOf(first)).toBeLessThan(lines.indexOf(second));
  },
);

When(/^chamo POST \/issue-templates$/, async ({ world }) => {
  await world.call("POST", "/issue-templates", {
    token: world.me!.token,
    body: {
      issueType: "bug",
      fields: [{ key: "passos", label: "Passos para reproduzir", required: true }],
    },
  });
});
