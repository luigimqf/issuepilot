// Steps de RF-018, RF-019 e RF-020 (feedback, override e mudança de escopo), feature 012. O CLI é o MCP server
// real por stdio; a escrita da versão nova é simulada (feedback.shared.ts). "vejo {string}"
// (autenticacao.steps.ts) confere a saída do CLI enquanto `world.data.cliOutput` existe; os passos de tela a
// apagam antes de abrir o console.
import { expect, type Page } from "@playwright/test";
import { Given, Then, When, type Person, type World } from "./fixtures.js";
import { intakeSetup, INTAKE_TIMEOUT, poEdits, waitState } from "./intake.shared.js";
import {
  AC2_TEXT,
  APPROVALS_PATH,
  BLOCKER_FEEDBACK,
  BLOCKER_RULE,
  createRuleAtVersion,
  DESCRIPTION_WITHOUT_AC2,
  feedbacksOf,
  issueState,
  KEY,
  latestFeedback,
  OVERRIDE_JUSTIFICATION,
  parseFeedbackCommand,
  pendingOverride,
  pendingScopeChange,
  personWithRole,
  rejectedByBlocker,
  reviewWithThreeTasks,
  runFeedbackCommand,
  SCOPE_FEEDBACK,
  sendFeedback,
  waitCommentWith,
  type OverrideBody,
} from "./feedback.shared.js";
import { callTool, runSpecCommand, specOf, specSetup } from "./spec.shared.js";

const WARNING_FEEDBACK_EVENT = "feedback.submitted";

/** Abre "Aprovações pendentes" com a sessão da pessoa (a saída do CLI deixa de valer para "vejo"). */
async function openApprovals(world: World, page: Page, person: Person, tab?: "escopo") {
  world.data.cliOutput = undefined;
  await world.signIn(page, person);
  await page.goto(tab ? `${APPROVALS_PATH}?aba=${tab}` : APPROVALS_PATH);
  await expect(page.getByRole("heading", { level: 1, name: "Aprovações pendentes" })).toBeVisible();
}

/** Clica na ação da linha da tarefa, preenche a nota (se houver) e confirma no diálogo. */
async function decideOnScreen(page: Page, action: string, note?: string) {
  const row = page.getByRole("listitem").filter({ hasText: KEY });
  await row.getByRole("button", { name: new RegExp(`^${action}`) }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  if (note) await dialog.getByRole("textbox", { name: /Nota/ }).fill(note);
  await dialog.getByRole("button", { name: action, exact: true }).click();
}

async function statusOutput(world: World): Promise<string> {
  const status = await callTool(world, "get_issue_status", { issueKey: KEY });
  return status.text;
}

async function overrideOf(world: World): Promise<OverrideBody> {
  return (await latestFeedback(world)).overrides[0]!;
}

// ── Preparação ──

Given(/^"([^"]*)" em "spec_review" com a v1 \(T-1, T-2, T-3\)$/, async ({ world }, key: string) => {
  await reviewWithThreeTasks(world, key);
});

Given(
  /^"([^"]*)" em "spec_review" com AC-2 "([^"]*)"$/,
  async ({ world }, key: string, text: string) => {
    expect(text).toBe(AC2_TEXT);
    await reviewWithThreeTasks(world, key);
    const spec = await specOf(world, key);
    expect(spec?.current.acceptanceCriteria[1]).toEqual({ code: "AC-2", text: AC2_TEXT });
  },
);

Given(
  /^a regra blocker "([^"]*)" \(versão (\d+)\)$/,
  async ({ world }, title: string, version: string) => {
    await specSetup(world);
    await createRuleAtVersion(world, title, "blocker", Number(version));
  },
);

Given("a regra warning {string}", async ({ world }, title: string) => {
  await specSetup(world);
  await createRuleAtVersion(world, title, "warning");
});

Given(
  /^o trecho de "([^"]*)" v2 que proíbe enviar CPF a terceiros$/,
  async ({ world }, fileName: string) => {
    const { tenant } = await specSetup(world);
    const token = tenant.people.admin!.token;
    const first = await world.uploadDocument(token, "politica-lgpd.pdf", { fileName });
    expect(first.status, JSON.stringify(first.body)).toBe(202);
    await world.waitForIngestion(token, first.body.id);
    const second = await world.uploadDocument(token, "politica-lgpd-v2.pdf", {
      documentId: first.body.id,
      fileName,
    });
    expect(second.status, JSON.stringify(second.body)).toBe(202);
    const indexed = await world.waitForIngestion(token, first.body.id);
    expect(indexed.title).toBe(fileName);
    expect(indexed.indexedVersion).toBe(2);
    world.data.documentId = first.body.id;
  },
);

Given(/^um feedback recusado pela regra blocker R \(v3\)$/, async ({ world }) => {
  await rejectedByBlocker(world);
});

Given("um pedido de override pendente", async ({ world }) => {
  await pendingOverride(world);
});

Given("que sou Tech Lead e pedi o override", async ({ world }) => {
  // O dev do cenário é o próprio Tech Lead: ele envia o feedback, pede o override e tenta aprová-lo.
  const { tenant } = await intakeSetup(world);
  world.me = await world.addPerson(tenant, "lider", "tech_lead");
  (world.data.intake as { dev: Person }).dev = world.me;
  world.data.cliToken = undefined;
  await pendingOverride(world);
});

Given("uma mudança de escopo pendente em {string}", async ({ world }, key: string) => {
  expect(key).toBe(KEY);
  await pendingScopeChange(world);
});

Given(
  /^o tenant com "(PO ou Tech Lead|Só o PO)"(?: para mudanças de escopo)?$/,
  async ({ world }, option: string) => {
    const { tenant } = await intakeSetup(world);
    const patched = await world.call("PATCH", "/tenant", {
      token: tenant.people.admin!.token,
      body: { scopeChangeApprover: option === "Só o PO" ? "po_only" : "po_or_tech_lead" },
    });
    expect(patched.status, JSON.stringify(patched.body)).toBe(200);
  },
);

// ── Ações ──

// Com aspas dentro do comando (o texto do feedback ou a justificativa); sem elas (`--apply`), vale o passo de
// cli.steps.ts.
When(/^rodo "(\/issue-pilot:feedback [^"]*\\".*)"$/, async ({ world }, command: string) => {
  await runFeedbackCommand(world, parseFeedbackCommand(command));
});

When("envio o feedback {string}", async ({ world }, body: string) => {
  await reviewWithThreeTasks(world);
  await sendFeedback(world, body);
});

When("envio o feedback {string} sem justificativa", async ({ world }, body: string) => {
  await reviewWithThreeTasks(world);
  await sendFeedback(world, body);
});

When(
  "envio o feedback {string} com --justify {string}",
  async ({ world }, body: string, reason: string) => {
    await reviewWithThreeTasks(world);
    world.data.justification = reason;
    world.data.feedbackBody = body;
    await sendFeedback(world, body, reason);
  },
);

When("envio um feedback que manda o CPF para um serviço externo", async ({ world }) => {
  await reviewWithThreeTasks(world);
  await sendFeedback(world, "enviar o CPF do cliente para um serviço externo de antifraude");
});

When("envio feedback", async ({ world }) => {
  // A tarefa do cenário está fora de checkpoint: o envio é recusado antes de qualquer julgamento.
  await specSetup(world);
  await sendFeedback(world, "usar fila em vez de cron");
});

When("um Tech Lead aprova o override", async ({ world, page }) => {
  const lead = await personWithRole(world, "lider", "tech_lead");
  world.data.approver = lead;
  await openApprovals(world, page, lead);
  await decideOnScreen(page, "Aprovar");
  await expect.poll(async () => (await overrideOf(world)).status).toBe("approved");
});

When("um Tech Lead nega com a nota {string}", async ({ world, page }, note: string) => {
  const lead = await personWithRole(world, "lider", "tech_lead");
  world.data.approver = lead;
  await openApprovals(world, page, lead);
  await decideOnScreen(page, "Negar", note);
  await expect.poll(async () => (await overrideOf(world)).status).toBe("denied");
});

When("tento aprová-lo", async ({ world, page }) => {
  await openApprovals(world, page, world.me!);
  await decideOnScreen(page, "Aprovar");
});

When("um Developer chama POST \\/overrides\\/\\{id}\\/decision", async ({ world }) => {
  const developer = await personWithRole(world, "outro-dev", "developer");
  // "recebe {int} com code {string}" (plataforma.steps.ts) confere `world.data.results`.
  world.data.results = [
    await world.call("POST", `/overrides/${world.data.overrideId as string}/decision`, {
      token: developer.token,
      body: { decision: "approved" },
    }),
  ];
});

When("o PO a aprova em {string}", async ({ world, page }, screen: string) => {
  expect(screen).toBe("Aprovações pendentes");
  const po = await personWithRole(world, "po", "po");
  world.data.approver = po;
  await openApprovals(world, page, po, "escopo");
  await decideOnScreen(page, "Aprovar mudança");
  await expect.poll(async () => (await latestFeedback(world)).scopeChange?.status).toBe("approved");
});

When("o PO a recusa com a nota {string}", async ({ world, page }, note: string) => {
  const po = await personWithRole(world, "po", "po");
  world.data.approver = po;
  world.data.note = note;
  await openApprovals(world, page, po, "escopo");
  await decideOnScreen(page, "Manter escopo", note);
  await expect.poll(async () => (await latestFeedback(world)).scopeChange?.status).toBe("rejected");
});

When("o PO remove o AC-2 direto no Jira e a DoR passa", async ({ world }) => {
  await poEdits(world, KEY, { description: DESCRIPTION_WITHOUT_AC2 }, ["description"]);
});

When("um Tech Lead aprova uma mudança de escopo", async ({ world, page }) => {
  const lead = await personWithRole(world, "lider", "tech_lead");
  world.data.approver = lead;
  await openApprovals(world, page, lead, "escopo");
  await decideOnScreen(page, "Aprovar mudança");
});

When("um Tech Lead chama POST \\/scope-changes\\/\\{id}\\/decision", async ({ world }) => {
  const lead = await personWithRole(world, "lider", "tech_lead");
  // "recebe {int} com code {string}" (plataforma.steps.ts) confere `world.data.results`.
  world.data.results = [
    await world.call("POST", `/scope-changes/${world.data.scopeChangeId as string}/decision`, {
      token: lead.token,
      body: { decision: "approved" },
    }),
  ];
});

// ── Verificações: RF-018 ──

Then("um comentário com o texto e o meu nome no corpo é criado no Jira", async ({ world }) => {
  const { dev } = await intakeSetup(world);
  const body = await waitCommentWith(world, [
    `Feedback de ${dev.name} (checkpoint 1):`,
    "usar fila em vez de cron para o reprocessamento",
  ]);
  expect(body).toBe(
    `Feedback de ${dev.name} (checkpoint 1): usar fila em vez de cron para o reprocessamento`,
  );
});

Then(
  /^a v(\d+) é criada com (T-\d+) "invalidated" e (T-\d+) nova$/,
  async ({ world }, version: string, invalidated: string, added: string) => {
    const spec = await specOf(world, KEY);
    expect(spec?.currentVersion, world.data.cliOutput as string).toBe(Number(version));
    const byCode = new Map(spec!.planTasks.map((task) => [task.code, task]));
    expect(byCode.get(invalidated)).toMatchObject({
      status: "invalidated",
      invalidatedInVersion: Number(version),
    });
    expect(byCode.get(added)).toMatchObject({
      status: "pending",
      introducedInVersion: Number(version),
    });
    const feedback = await latestFeedback(world);
    expect(feedback).toMatchObject({
      outcome: "accepted",
      resultingSpecVersion: Number(version),
      pendingApplication: false,
    });
  },
);

Then("a tarefa volta a {string}", async ({ world }, state: string) => {
  expect(await issueState(world)).toBe(state);
});

Then(
  /^vejo "(Feedback recusado: [^"]*(?:\\"[^"]*)*)" seguido da explicação$/,
  async ({ world }, text: string) => {
    const expected = text.split('\\"').join('"');
    const output = world.data.cliOutput as string;
    expect(output).toContain(expected);
    // Depois do ponto vem a explicação do servidor e, no fim, o que o dev pode fazer.
    const rest = output.slice(output.indexOf(expected) + expected.length);
    expect(rest.trim().length).toBeGreaterThan("Você pode reformular ou pedir override.".length);
    expect(output).toContain("Você pode reformular ou pedir override.");
  },
);

Then(
  "nenhuma versão de spec é criada e a tarefa continua em {string}",
  async ({ world }, state: string) => {
    expect((await specOf(world, KEY))?.currentVersion).toBe(1);
    expect(await issueState(world)).toBe(state);
  },
);

Then(
  "o evento {string} registra outcome {string} e a regra citada",
  async ({ world }, eventType: string, outcome: string) => {
    const { tenant, dev } = await intakeSetup(world);
    const events = await world.issueEvents(tenant, world.data.issueId as string, eventType);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      actor_type: "user",
      actor_id: dev.id,
      payload: { outcome, checkpoint: "plan", ruleVersionIds: [world.data.ruleVersionId] },
    });
    // O texto do feedback nunca vai para o evento.
    expect(JSON.stringify(events[0]!.payload)).not.toContain(BLOCKER_FEEDBACK);
  },
);

Then("a recusa cita {string}", async ({ world }, citation: string) => {
  expect(world.data.cliOutput as string).toContain(
    `Feedback recusado: conflita com o documento "${citation}".`,
  );
  const feedback = await latestFeedback(world);
  expect(feedback.outcome).toBe("rejected_conflict");
  expect(feedback.conflicts).toHaveLength(1);
  expect(feedback.conflicts[0]).toMatchObject({
    source: "document",
    severity: "blocker",
    document: { documentId: world.data.documentId, title: "politica-lgpd.pdf", version: 2 },
  });
});

Then(
  "o feedback é aceito e a justificativa aparece no comentário do Jira e na auditoria",
  async ({ world }) => {
    const { tenant, dev } = await intakeSetup(world);
    const reason = world.data.justification as string;
    const feedback = await latestFeedback(world);
    expect(feedback, world.data.cliOutput as string).toMatchObject({
      outcome: "accepted",
      warningJustification: reason,
      resultingSpecVersion: 2,
    });
    expect(world.data.cliOutput as string).toContain("Feedback aceito. Spec v2 gerada:");
    const comment = await waitCommentWith(world, [`Justificativa: ${reason}`]);
    expect(comment).toBe(
      [
        `Feedback de ${dev.name} (checkpoint 1): ${world.data.feedbackBody as string}`,
        `Justificativa: ${reason}`,
      ].join("\n"),
    );
    const events = await world.issueEvents(
      tenant,
      world.data.issueId as string,
      WARNING_FEEDBACK_EVENT,
    );
    expect(events.at(-1)).toMatchObject({
      payload: {
        outcome: "accepted",
        warningJustification: reason,
        ruleVersionIds: [world.data.ruleVersionId],
      },
    });
  },
);

// ── Verificações: RF-019 ──

Then(
  "o pedido fica {string} e aparece em {string} para Tech Leads e Admins",
  async ({ world, page }, _status: string, screen: string) => {
    expect(screen).toBe("Aprovações pendentes");
    const override = await overrideOf(world);
    expect(override).toMatchObject({
      status: "requested",
      ruleTitle: BLOCKER_RULE,
      ruleVersion: 3,
      justification: OVERRIDE_JUSTIFICATION,
    });
    const output = world.data.cliOutput;
    const { tenant } = await intakeSetup(world);
    const lead = await personWithRole(world, "lider", "tech_lead");
    for (const person of [lead, tenant.people.admin!]) {
      await openApprovals(world, page, person);
      const row = page.getByRole("listitem").filter({ hasText: KEY });
      await expect(row).toContainText(BLOCKER_RULE);
      await expect(row).toContainText(OVERRIDE_JUSTIFICATION);
      await expect(row.getByRole("button", { name: /^Aprovar/ })).toBeVisible();
    }
    world.data.cliOutput = output;
  },
);

Then("um comentário no Jira avisa que há um override aguardando aprovação", async ({ world }) => {
  const { dev } = await intakeSetup(world);
  const body = await waitCommentWith(world, ["Override pedido por"]);
  expect(body).toBe(
    `Override pedido por ${dev.name} para a regra "${BLOCKER_RULE}" (v3). Aguardando aprovação de um Tech Lead ou Admin.`,
  );
});

Then("o feedback fica com outcome {string}", async ({ world }, outcome: string) => {
  await expect.poll(async () => (await latestFeedback(world)).outcome).toBe(outcome);
  const feedback = await latestFeedback(world);
  expect(feedback.pendingApplication).toBe(true);
  expect(feedback.resultingSpecVersion).toBeNull();
  // A decisão não escreve spec nem move a tarefa (ADR-0015).
  expect((await specOf(world, KEY))?.currentVersion).toBe(1);
  expect(await issueState(world)).toBe("spec_review");
});

Then(
  "a auditoria registra regra, versão, justificativa, quem pediu e quem aprovou",
  async ({ world }) => {
    const { tenant, dev } = await intakeSetup(world);
    const approver = world.data.approver as Person;
    const events = await world.issueEvents(
      tenant,
      world.data.issueId as string,
      "override.decided",
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      actor_type: "user",
      actor_id: approver.id,
      payload: {
        overrideId: world.data.overrideId,
        decision: "approved",
        ruleVersionId: world.data.ruleVersionId,
        justification: OVERRIDE_JUSTIFICATION,
        requestedBy: dev.id,
        decidedBy: approver.id,
      },
    });
    const requested = await world.issueEvents(
      tenant,
      world.data.issueId as string,
      "override.requested",
    );
    expect(requested).toHaveLength(1);
    expect(requested[0]).toMatchObject({ actor_id: dev.id });
  },
);

Then("um comentário no Jira registra o override", async ({ world }) => {
  const approver = world.data.approver as Person;
  const body = await waitCommentWith(world, ["Override aprovado por"]);
  expect(body).toBe(
    `Override aprovado por ${approver.name} para a regra "${BLOCKER_RULE}" (v3). Justificativa: ${OVERRIDE_JUSTIFICATION}`,
  );
});

Then("o \\/issue-pilot:status mostra o aviso do override aprovado", async ({ world }) => {
  const approver = world.data.approver as Person;
  expect(await statusOutput(world)).toContain(
    `Override aprovado por ${approver.name}. Rode /issue-pilot:feedback --id ${KEY} --apply para aplicar o feedback.`,
  );
});

Then("a nova versão da spec é criada a partir do feedback", async ({ world }) => {
  const { tenant } = await intakeSetup(world);
  const spec = await specOf(world, KEY);
  expect(spec?.currentVersion, world.data.cliOutput as string).toBe(2);
  const feedback = await latestFeedback(world);
  expect(feedback).toMatchObject({
    outcome: "overridden",
    resultingSpecVersion: 2,
    pendingApplication: false,
  });
  expect(await issueState(world)).toBe("spec_review");
  // A versão fere a regra do override de propósito: o servidor a aceitou e registrou o desconto.
  const events = await world.issueEvents(
    tenant,
    world.data.issueId as string,
    "spec.version_created",
  );
  expect(events.at(-1)).toMatchObject({
    payload: { feedbackId: feedback.id, overriddenRuleVersionIds: [world.data.ruleVersionId] },
  });
});

Then(/^vejo o texto do override aplicado na spec v(\d+)$/, async ({ world }, version: string) => {
  const approver = world.data.approver as Person;
  expect(world.data.cliOutput as string).toContain(
    `Override aprovado por ${approver.name}. O feedback foi aplicado na spec v${version}.`,
  );
});

Then(
  "o feedback continua recusado e o dev vê a nota no \\/issue-pilot:status",
  async ({ world }) => {
    const approver = world.data.approver as Person;
    const feedback = await latestFeedback(world);
    expect(feedback).toMatchObject({ outcome: "rejected_conflict", pendingApplication: false });
    expect(feedback.overrides[0]).toMatchObject({ status: "denied", note: "use mascaramento" });
    expect(await statusOutput(world)).toContain(
      `Override negado por ${approver.name}: use mascaramento`,
    );
    expect((await specOf(world, KEY))?.currentVersion).toBe(1);
  },
);

Then("recebo 409 e vejo {string}", async ({ world, page }, text: string) => {
  await expect(page.getByRole("dialog").getByText(text, { exact: true })).toBeVisible();
  expect((await overrideOf(world)).status).toBe("requested");
  // O mesmo pedido pela API, com a sessão de quem pediu.
  const direct = await world.call<{ code: string; message: string }>(
    "POST",
    `/overrides/${world.data.overrideId as string}/decision`,
    { token: world.me!.token, body: { decision: "approved" } },
  );
  expect(direct.status, JSON.stringify(direct.body)).toBe(409);
  expect(direct.body.message).toBe(text);
});

// ── Verificações: RF-020 ──

Then("o feedback é marcado como mudança de escopo", async ({ world }) => {
  const feedback = await latestFeedback(world);
  expect(feedback.outcome, world.data.cliOutput as string).toBe("scope_change");
  expect(feedback.scopeChange).toMatchObject({
    status: "pending",
    affectedAcceptanceCriteria: ["AC-2"],
  });
  expect((await specOf(world, KEY))?.currentVersion).toBe(1);
});

Then(
  "um comentário no Jira pede a validação do PO explicando a mudança no AC-2",
  async ({ world }) => {
    const body = await waitCommentWith(world, ["muda o escopo (AC-2):"]);
    expect(body.startsWith(`O feedback "${SCOPE_FEEDBACK}" muda o escopo (AC-2): `)).toBe(true);
    expect(body.endsWith(". PO, valide no Issue-Pilot ou ajuste a tarefa.")).toBe(true);
  },
);

Then("a mudança aparece em {string}", async ({ world, page }, screen: string) => {
  expect(screen).toBe("Aprovações pendentes");
  const output = world.data.cliOutput;
  const po = await personWithRole(world, "po", "po");
  await openApprovals(world, page, po, "escopo");
  const row = page.getByRole("listitem").filter({ hasText: KEY });
  await expect(row).toContainText(SCOPE_FEEDBACK);
  await expect(row).toContainText("AC-2");
  await expect(row.getByRole("button", { name: /^Aprovar mudança/ })).toBeVisible();
  await expect(row.getByRole("button", { name: /^Manter escopo/ })).toBeVisible();
  world.data.cliOutput = output;
});

Then(
  /^"([^"]*)" volta a "ready" e o próximo "\/issue-pilot:spec" gera a v(\d+) aplicando o feedback$/,
  async ({ world }, key: string, version: string) => {
    const { tenant } = await intakeSetup(world);
    const approver = world.data.approver as Person;
    await waitState(world, key, ["ready"]);
    expect(await statusOutput(world)).toContain(
      `Mudança de escopo aprovada por ${approver.name}. Rode /issue-pilot:spec --id ${key} para aplicar o feedback.`,
    );
    const pending = (await feedbacksOf(world, key)).filter((item) => item.pendingApplication);
    expect(pending).toHaveLength(1);
    world.data.specFeedbackId = pending[0]!.id;
    await runSpecCommand(world, key);
    const spec = await specOf(world, key);
    expect(spec?.currentVersion, world.data.cliOutput as string).toBe(Number(version));
    expect(await issueState(world, key)).toBe("spec_review");
    expect(await latestFeedback(world, key)).toMatchObject({
      outcome: "scope_change",
      resultingSpecVersion: Number(version),
      pendingApplication: false,
    });
    const decided = await world.issueEvents(
      tenant,
      world.data.issueId as string,
      "scope_change.decided",
    );
    expect(decided).toHaveLength(1);
    expect(decided[0]).toMatchObject({
      actor_type: "user",
      actor_id: approver.id,
      payload: { status: "approved" },
    });
  },
);

Then(
  /^"([^"]*)" volta a "([^"]*)", o feedback não é aplicado e a nota aparece no \/issue-pilot:status$/,
  async ({ world }, key: string, state: string) => {
    const approver = world.data.approver as Person;
    await waitState(world, key, [state]);
    const feedback = await latestFeedback(world, key);
    expect(feedback).toMatchObject({ outcome: "scope_change", pendingApplication: false });
    expect(feedback.scopeChange).toMatchObject({ status: "rejected", note: world.data.note });
    expect((await specOf(world, key))?.currentVersion).toBe(1);
    expect(await statusOutput(world)).toContain(
      `Mudança de escopo recusada por ${approver.name}: ${world.data.note as string}`,
    );
  },
);

Then(
  /^a mudança fica "([^"]*)" e "([^"]*)" volta a "ready"$/,
  async ({ world }, status: string, key: string) => {
    const { tenant } = await intakeSetup(world);
    await waitState(world, key, ["ready"]);
    await expect
      .poll(async () => (await latestFeedback(world, key)).scopeChange?.status, {
        timeout: INTAKE_TIMEOUT,
      })
      .toBe(status);
    expect((await latestFeedback(world, key)).pendingApplication).toBe(false);
    const decided = await world.issueEvents(
      tenant,
      world.data.issueId as string,
      "scope_change.decided",
    );
    expect(decided).toHaveLength(1);
    expect(decided[0]).toMatchObject({ actor_type: "system", payload: { status } });
  },
);

Then("a decisão vale como a do PO", async ({ world }) => {
  const approver = world.data.approver as Person;
  await expect.poll(async () => (await latestFeedback(world)).scopeChange?.status).toBe("approved");
  const feedback = await latestFeedback(world);
  expect(feedback.scopeChange?.decidedBy?.id).toBe(approver.id);
  expect(feedback.pendingApplication).toBe(true);
  await waitState(world, KEY, ["ready"]);
});
