// Steps de RF-016 (listar, ver e acompanhar tarefas no CLI), feature 010. Os comandos são as ferramentas do
// MCP server real (`rodo "/issue-pilot:…"` está em cli.steps.ts); "vejo {string}" confere a saída do CLI.
import { expect } from "@playwright/test";
import { loggedInToken, run } from "./cli.steps.js";
import { Given, Then, When } from "./fixtures.js";
import {
  anaAccount,
  createTemplate,
  descriptionWith,
  intakeSetup,
  OPT_IN_LABEL,
  poCreates,
  poEdits,
  waitDelivery,
  waitState,
} from "./intake.shared.js";

const FEATURE_SECTIONS = ["Contexto", "Regras de negócio", "Critérios de aceite"];
const BUG_SECTIONS = ["Passos para reproduzir"];

Given("que estou logado no CLI", async ({ world }) => {
  await intakeSetup(world);
  await loggedInToken(world);
});

Given("bugs e features atribuídos a mim em vários estados", async ({ world }) => {
  await intakeSetup(world);
  await createTemplate(world, "bug", BUG_SECTIONS);
  const mine = { labels: [OPT_IN_LABEL], assignee: anaAccount(world) };
  const tasks: Array<[string, Parameters<typeof poCreates>[2], string]> = [
    [
      "PAG-50",
      {
        ...mine,
        issueType: "Bug",
        summary: "Pix em duplicidade",
        priority: "High",
        description: descriptionWith(BUG_SECTIONS),
      },
      "ready",
    ],
    ["PAG-51", { ...mine, issueType: "Bug", summary: "Boleto sem vencimento" }, "needs_info"],
    [
      "PAG-52",
      {
        ...mine,
        issueType: "Story",
        summary: "Pagar com Pix",
        description: descriptionWith(FEATURE_SECTIONS),
      },
      "ready",
    ],
    [
      "PAG-53",
      {
        labels: [OPT_IN_LABEL],
        issueType: "Bug",
        summary: "Estorno de outro dev",
        description: descriptionWith(BUG_SECTIONS),
        assignee: { accountId: `acc-bia-${world.runId}`, displayName: "Bia", email: null },
      },
      "ready",
    ],
  ];
  for (const [key, fields, state] of tasks) {
    await poCreates(world, key, fields);
    await waitState(world, key, [state]);
  }
});

Then(
  "vejo só os bugs em {string} atribuídos a mim, com chave, título, tipo, prioridade e estado",
  async ({ world }, state: string) => {
    const output = world.data.cliOutput as string;
    for (const text of ["PAG-50", "Pix em duplicidade", "bug", "High", state]) {
      expect(output).toContain(text);
    }
    for (const key of ["PAG-51", "PAG-52", "PAG-53"]) expect(output).not.toContain(key);
    // A importação sob demanda aconteceu de verdade (API → fila → worker → Jira fake): sem aviso.
    expect(output).not.toContain("Não foi possível consultar o Jira");
    expect(output).not.toContain("ainda não está vinculada");
  },
);

When(/^rodo "\/issue-pilot:list" sem tarefas atribuídas$/, async ({ world }) => {
  await intakeSetup(world);
  await loggedInToken(world);
  await run(world, "list_issues");
});

/** Tarefa gravada direto no banco, no estado pedido, atribuída a Ana. */
Given("{string} em {string}", async ({ world }, key: string, state: string) => {
  const { tenant, projectId, dev } = await intakeSetup(world);
  if (state === "needs_info") {
    // RF-015: a tarefa incompleta nasce no Jira e entra pela DoR.
    await poCreates(world, key, {
      issueType: "Story",
      labels: [OPT_IN_LABEL],
      description: descriptionWith(FEATURE_SECTIONS.slice(0, 2)),
    });
    await waitState(world, key, [state]);
    return;
  }
  world.data.issueId = await world.seedIssue(tenant, projectId, key, state, {
    assigneeUserId: dev.id,
  });
  world.data.issueKey = key;
});

Then(
  "vejo a tarefa, a spec atual \\(se houver), o histórico de feedback e o estado",
  async ({ world }) => {
    const output = world.data.cliOutput as string;
    for (const text of [
      "PAG-42",
      "Tarefa PAG-42",
      "Estado: spec_review",
      "Spec: ainda não gerada.",
      "Feedback: nenhum.",
    ]) {
      expect(output).toContain(text);
    }
  },
);

When(
  /^rodo "\/issue-pilot:show --id (\S+)" de um projeto a que não tenho acesso$/,
  async ({ world }, key: string) => {
    const { tenant } = await intakeSetup(world);
    const created = await world.call<{ id: string }>("POST", "/projects", {
      token: tenant.people.admin!.token,
      body: { name: "Financeiro" },
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    await world.seedIssue(tenant, created.body.id, key, "ready");
    // Bia só tem papel no projeto Pagamentos.
    world.me = await world.addPerson(tenant, "bia", "developer", "Pagamentos");
    await loggedInToken(world);
    await run(world, "get_issue", { issueKey: key });
  },
);

// Feature 011: `"PAG-42" em "spec_review" com a v1` está em spec.steps.ts (a v1 nasce pelo fluxo real).
When("o PO edita a descrição no Jira", async ({ world }) => {
  const key = world.data.issueKey as string;
  await poEdits(world, key, { description: "## Contexto\n\nMudou." }, ["description"]);
  // O worker grava a edição (`external_updated_at`) ao fechar a entrega.
  await waitDelivery(world, "processed");
});

Then("o estado não muda", async ({ world }) => {
  const { tenant } = await intakeSetup(world);
  expect((await world.issueByKey(tenant, world.data.issueKey as string))?.state).toBe(
    "spec_review",
  );
});

Then(
  /^o "\/issue-pilot:status --id (\S+)" mostra "([^"]*)"$/,
  async ({ world }, key: string, text: string) => {
    expect(await run(world, "get_issue_status", { issueKey: key })).toContain(text);
  },
);
