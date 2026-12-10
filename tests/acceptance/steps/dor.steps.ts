// Steps de RF-015 (Definition of Ready), feature 010. O PO age no Jira (fake com pasta compartilhada) e o
// webhook assinado chega à API; o worker do e2e relê a tarefa e decide a entrada.
import { expect } from "@playwright/test";
import { Given, Then, When } from "./fixtures.js";
import {
  anaAccount,
  createTemplate,
  descriptionWith,
  intakeSetup,
  OPT_IN_LABEL,
  poCreates,
  poEdits,
  waitComment,
  waitDelivery,
  waitState,
} from "./intake.shared.js";

const FEATURE_SECTIONS = ["Contexto", "Regras de negócio", "Critérios de aceite"];

Given(
  "o projeto {string} mapeado ao projeto {string} do Jira",
  async ({ world }, _project: string, _key: string) => {
    await intakeSetup(world);
  },
);

Given(
  "o template {string} com os obrigatórios {string}, {string} e {string}",
  async ({ world }, type: string, a: string, b: string, c: string) => {
    await createTemplate(world, type, [a, b, c]);
  },
);

When("o PO cria {string} sem a label {string}", async ({ world }, key: string, _label: string) => {
  await poCreates(world, key, { description: descriptionWith(FEATURE_SECTIONS) });
});

Then(
  "{string} não entra na pipeline e nenhum comentário é feito",
  async ({ world }, key: string) => {
    const { tenant } = await intakeSetup(world);
    await waitDelivery(world, "ignored");
    expect(await world.issueByKey(tenant, key)).toBeNull();
    expect(world.jiraComments(tenant, key)).toEqual([]);
  },
);

Given("{string} sem a label", async ({ world }, key: string) => {
  const { tenant } = await intakeSetup(world);
  await poCreates(world, key, { description: descriptionWith(FEATURE_SECTIONS) });
  await waitDelivery(world, "ignored");
  expect(await world.issueByKey(tenant, key)).toBeNull();
});

When("o PO adiciona a label {string}", async ({ world }, label: string) => {
  await poEdits(world, world.data.issueKey as string, { labels: [label] }, ["labels"]);
});

Then(
  "a DoR roda e {string} entra em {string} ou {string}",
  async ({ world }, key: string, a: string, b: string) => {
    const { tenant } = await intakeSetup(world);
    await waitState(world, key, [a, b]);
    const issue = await world.issueByKey(tenant, key);
    expect(issue!.dor_result).not.toBeNull();
    const validated = await world.issueEvents(tenant, issue!.id, "issue.dor_validated");
    expect(validated).toHaveLength(1);
  },
);

When(
  "o PO cria {string} do tipo feature, com a label {string} e as três seções preenchidas na descrição",
  async ({ world }, key: string, label: string) => {
    await poCreates(world, key, {
      issueType: "Story",
      labels: [label],
      description: descriptionWith(FEATURE_SECTIONS),
      assignee: anaAccount(world),
    });
  },
);

Then("{string} entra na pipeline em {string}", async ({ world }, key: string, state: string) => {
  await waitState(world, key, [state]);
});

When(
  "o PO cria {string} do tipo feature sem {string}",
  async ({ world }, key: string, missing: string) => {
    await poCreates(world, key, {
      issueType: "Story",
      labels: [OPT_IN_LABEL],
      description: descriptionWith(FEATURE_SECTIONS.filter((section) => section !== missing)),
    });
  },
);

Then("{string} fica em {string}", async ({ world }, key: string, state: string) => {
  await waitState(world, key, [state]);
});

Then("um comentário no Jira diz {string}", async ({ world }, text: string) => {
  await waitComment(world, world.data.issueKey as string, text);
});

When("o PO preenche {string} no Jira", async ({ world }, _section: string) => {
  await poEdits(
    world,
    world.data.issueKey as string,
    { description: descriptionWith(FEATURE_SECTIONS) },
    ["description"],
  );
});

Then("{string} vai para {string}", async ({ world }, key: string, state: string) => {
  const { tenant } = await intakeSetup(world);
  await waitState(world, key, [state]);
  const issue = await world.issueByKey(tenant, key);
  const transitions = await world.issueEvents(tenant, issue!.id, "issue.transitioned");
  expect(transitions.at(-1)).toMatchObject({
    from_state: "needs_info",
    to_state: state,
    actor_type: "system",
  });
});

Given("que não há template para {string}", async ({ world }, type: string) => {
  const { tenant } = await intakeSetup(world);
  const listed = await world.call<{ data: Array<{ issueType: string }> }>(
    "GET",
    "/issue-templates",
    { token: tenant.people.admin!.token },
  );
  expect(listed.body.data.map((template) => template.issueType)).not.toContain(type);
});

When("o PO cria {string} do tipo spike", async ({ world }, key: string) => {
  await poCreates(world, key, {
    issueType: "Spike",
    labels: [OPT_IN_LABEL],
    description: "Investigar o provedor de Pix.",
  });
});

Then(
  "{string} fica em {string} com o comentário {string}",
  async ({ world }, key: string, state: string, text: string) => {
    await waitState(world, key, [state]);
    await waitComment(world, key, text);
  },
);
