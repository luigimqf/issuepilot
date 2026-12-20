// Steps de RF-023 e RF-024 (PR draft, checkpoint 3, revisão de terceiro e merge), feature 014. A simulação do
// `pr-writer`, do revisor e do GitHub está em pr.shared.ts.
import { expect } from "@playwright/test";
import { cli, run } from "./cli.steps.js";
import { Given, Then, When } from "./fixtures.js";
import {
  BLOCKER_RULE,
  createRuleAtVersion,
  feedbacksOf,
  issueState,
  waitCommentWith,
} from "./feedback.shared.js";
import { startGates, startImplementation } from "./implementacao.shared.js";
import { intakeSetup, INTAKE_TIMEOUT } from "./intake.shared.js";
import {
  backToImplReview,
  BRANCH,
  githubPullRequest,
  githubStore,
  inCodeReview,
  inImplReview,
  inPrDraft,
  KEY,
  PR_SUMMARY,
  PR_TITLE,
  pullRequestEvent,
  pullRequestRow,
  review,
  REVIEW_AGAINST_RULE,
  REVIEW_OK,
  REVIEWER,
  reviewerFeedback,
  runApproveCommand,
  runDevWithReviewerDelta,
  waitIssueState,
  waitReviewerFeedback,
} from "./pr.shared.js";
import { callTool, specOf } from "./spec.shared.js";

// ── RF-023: preparação ──

Given('"PAG-42" em "impl_review" com todos os gates bloqueantes aprovados', async ({ world }) => {
  await inImplReview(world);
});

Given("que o GitHub recusa a criação do PR", async ({ world }) => {
  (await githubStore(world)).setFailure("open_pull_request");
});

Given("o CP2 aprovado e o PR ainda não aberto", async ({ world }) => {
  await inImplReview(world);
  const store = await githubStore(world);
  store.setFailure("open_pull_request");
  await runApproveCommand(world);
  expect(await issueState(world)).toBe("impl_review");
  expect(await pullRequestRow(world)).toBeNull();
  store.setFailure(null);
});

Given('"PAG-42" com PR aberto', async ({ world }) => {
  await inPrDraft(world);
});

Given('"PAG-42" em "impl_review" com um feedback aceito ainda sem versão', async ({ world }) => {
  await inImplReview(world);
  // Só o envio: o `spec-writer` não chegou a salvar o delta.
  const sent = await callTool(world, "submit_feedback", {
    issueKey: KEY,
    body: "usar fila em vez de cron para o reprocessamento",
  });
  expect(sent.isError, sent.text).toBe(false);
  const [feedback] = await feedbacksOf(world);
  expect(feedback).toMatchObject({ outcome: "accepted", pendingApplication: true });
});

// ── RF-023: verificações ──

Then(
  "a branch é enviada ao GitHub e um PR draft é aberto contra o branch padrão",
  async ({ world }) => {
    const session = await cli(world);
    expect((await githubStore(world)).branchHead(BRANCH)).toBe(session.headCommit());
    const pull = await githubPullRequest(world);
    expect(pull).toMatchObject({ draft: true, state: "open", head: BRANCH, base: "main" });
    expect(await pullRequestRow(world)).toMatchObject({
      state: "draft",
      head_branch: BRANCH,
      base_branch: "main",
      number: pull.number,
    });
  },
);

Then("o título segue o padrão de PR da empresa e cita {string}", async ({ world }, key: string) => {
  const pull = await githubPullRequest(world);
  expect(pull.title).toBe(PR_TITLE);
  expect(pull.title).toContain(key);
});

Then(
  "a descrição tem resumo da spec, checklist dos ACs com evidência, resultado dos gates e link da tarefa",
  async ({ world }) => {
    const { body } = await githubPullRequest(world);
    const spec = (await specOf(world, KEY))!;
    expect(body).toContain(PR_SUMMARY);
    spec.current.acceptanceCriteria.forEach((criterion, index) => {
      expect(body).toContain(
        `- [x] ${criterion.code}: ${criterion.text} Evidência: tests/pix.test.ts:${index + 10}`,
      );
    });
    for (const gate of [
      "test-runner",
      "code-reviewer",
      "security-auditor",
      "acceptance-verifier",
    ]) {
      expect(body).toContain(`Iteração 1, ${gate}: passou.`);
    }
    expect(body).toContain(`/browse/${KEY})`);
    expect(body).toContain(`Spec v${spec.currentVersion} em \`.issue-pilot/specs/${KEY}/\``);
  },
);

Then("um comentário no Jira traz o link do PR", async ({ world }) => {
  const row = await pullRequestRow(world);
  await waitCommentWith(world, [`PR aberto para revisão: ${row!.url}`]);
});

Then("vejo o aviso do PR draft aberto", async ({ world }) => {
  const row = await pullRequestRow(world);
  expect(world.data.cliOutput).toContain(
    `PR draft aberto: ${row!.url}. Confira e rode /issue-pilot:approve --id ${KEY} para pedir revisão.`,
  );
});

Then("o PR draft é aberto", async ({ world }) => {
  expect(await githubPullRequest(world)).toMatchObject({ draft: true, state: "open" });
  expect(world.data.cliOutput).toContain("PR draft aberto: ");
});

Then("vejo que a tarefa já tem um PR", async ({ world }) => {
  const row = await pullRequestRow(world);
  expect(world.data.cliOutput).toContain(`Esta tarefa já tem um PR: ${row!.url}.`);
  expect((await githubStore(world)).pullRequests()).toHaveLength(1);
});

// ── RF-024: checkpoint 3 ──

Given(
  /^que "PAG-42" chegou a "(pr_draft|in_code_review)" pelo fluxo$/,
  async ({ world }, state: string) => {
    if (state === "pr_draft") await inPrDraft(world);
    else await inCodeReview(world);
  },
);

Then("o PR sai de draft", async ({ world }) => {
  expect(await githubPullRequest(world)).toMatchObject({ draft: false, state: "open" });
  expect((await pullRequestRow(world))!.state).toBe("ready_for_review");
});

Given("um commit novo enviado à branch depois dos gates", async ({ world }) => {
  const session = await cli(world);
  session.writeFile("src/depois-dos-gates.txt", "sem gates\n");
  session.commitAll("fix: ajuste depois dos gates");
  session.git("push", "--quiet", "origin", BRANCH);
});

// ── RF-024: revisão ──

When(
  'o revisor envia uma revisão "Request changes" no GitHub com 2 comentários',
  async ({ world }) => {
    await review(world, "changes_requested", REVIEW_OK, [
      { body: "Aqui o cron pode disparar duas vezes.", path: "src/T-1.txt", line: 1 },
      { body: "Faltou o teste do reprocessamento.", path: "src/T-2.txt", line: 1 },
    ]);
  },
);

Then(
  'os comentários viram um feedback de origem "reviewer", validado no servidor',
  async ({ world }) => {
    await waitReviewerFeedback(world);
    const feedback = await reviewerFeedback(world);
    expect(feedback).toMatchObject({
      checkpoint: "pull_request",
      source: "reviewer",
      reviewerLogin: REVIEWER,
      outcome: "accepted",
    });
    for (const part of [
      REVIEW_OK,
      "src/T-1.txt:1 Aqui o cron pode disparar duas vezes.",
      "src/T-2.txt:1 Faltou o teste do reprocessamento.",
    ]) {
      expect(feedback.body).toContain(part);
    }
    // Uma chamada da IA do servidor, gravada com a tarefa.
    const { tenant } = await intakeSetup(world);
    const submitted = await world.issueEvents(
      tenant,
      world.data.issueId as string,
      "feedback.submitted",
    );
    expect(submitted.at(-1)).toMatchObject({ actor_type: "webhook", actor_id: "github" });
  },
);

Then(
  "a tarefa continua em {string} com o feedback pendente de aplicação",
  async ({ world }, state: string) => {
    expect(await issueState(world)).toBe(state);
    expect((await reviewerFeedback(world)).pendingApplication).toBe(true);
    expect((await pullRequestRow(world))!.state).toBe("changes_requested");
    // O webhook não moveu a tarefa: nenhuma transição saiu da revisão.
    const { tenant } = await intakeSetup(world);
    const transitions = await world.issueEvents(
      tenant,
      world.data.issueId as string,
      "issue.transitioned",
    );
    expect(transitions.at(-1)).toMatchObject({ to_state: "in_code_review" });
  },
);

Then(
  "o status mostra que o pedido do revisor ainda não virou versão da spec",
  async ({ world }) => {
    const status = await run(world, "get_issue_status", { issueKey: KEY });
    expect(status).toContain(
      `O pedido do revisor ${REVIEWER} ainda não virou versão da spec. Rode /issue-pilot:dev --id ${KEY}.`,
    );
    expect(status).toContain(
      `O revisor pediu mudanças no PR ${(await pullRequestRow(world))!.url}. Rode /issue-pilot:dev --id ${KEY} para atendê-las ou responda ao revisor no PR.`,
    );
  },
);

Given(
  '"PAG-42" em "in_code_review" com o pedido do revisor ainda sem versão',
  async ({ world }) => {
    await inCodeReview(world);
    await review(world, "changes_requested", REVIEW_OK);
    await waitReviewerFeedback(world);
    expect(await issueState(world)).toBe("in_code_review");
    expect((await reviewerFeedback(world)).pendingApplication).toBe(true);
  },
);

When("o dev retoma a implementação com o delta do revisor", async ({ world }) => {
  world.data.specVersionBefore = (await specOf(world, KEY))!.currentVersion;
  await runDevWithReviewerDelta(world);
});

Then('a tarefa foi para "implementing" pelo dev, com um ciclo novo de gates', async ({ world }) => {
  expect(await issueState(world)).toBe("implementing");
  const { tenant } = await intakeSetup(world);
  const transitions = await world.issueEvents(
    tenant,
    world.data.issueId as string,
    "issue.transitioned",
  );
  expect(transitions.at(-1)).toMatchObject({
    actor_type: "user",
    from_state: "in_code_review",
    to_state: "implementing",
  });
});

Then("a nova versão da spec com o delta é salva antes de implementar", async ({ world }) => {
  const spec = (await specOf(world, KEY))!;
  expect(spec.currentVersion).toBe((world.data.specVersionBefore as number) + 1);
  expect(await reviewerFeedback(world)).toMatchObject({
    resultingSpecVersion: spec.currentVersion,
    pendingApplication: false,
  });
  const opened = await startGates(world);
  expect(opened.isError, opened.text).toBe(false);
  expect(await issueState(world)).toBe("quality_check");
});

When("o dev tenta retomar a implementação", async ({ world }) => {
  const started = await startImplementation(world);
  expect(started.isError).toBe(true);
  world.data.cliOutput = started.text;
});

Then("o evento registra o revisor e o link da revisão", async ({ world }) => {
  const { tenant } = await intakeSetup(world);
  const events = await world.issueEvents(
    tenant,
    world.data.issueId as string,
    "pull_request.review_submitted",
  );
  const feedback = await reviewerFeedback(world);
  expect(events.at(-1)).toMatchObject({
    actor_type: "webhook",
    payload: {
      state: "changes_requested",
      reviewerLogin: REVIEWER,
      reviewUrl: world.data.reviewUrl,
      feedbackId: feedback.id,
    },
  });
  // O texto da revisão não vai para evento nenhum.
  const all = await world.issueEvents(tenant, world.data.issueId as string);
  expect(JSON.stringify(all.map((event) => event.payload))).not.toContain("cron");
});

Given(
  '"PAG-42" em "implementing" com o feedback do revisor ainda sem versão',
  async ({ world }) => {
    await inCodeReview(world);
    await review(world, "changes_requested", REVIEW_OK);
    await waitReviewerFeedback(world);
    // O dev rodou o /issue-pilot:dev e parou antes de o spec-writer salvar o delta.
    const started = await startImplementation(world);
    expect(started.isError, started.text).toBe(false);
    expect(await issueState(world)).toBe("implementing");
    expect((await reviewerFeedback(world)).pendingApplication).toBe(true);
  },
);

When("a implementação tenta ir para os quality gates", async ({ world }) => {
  world.data.gatesAttempt = await startGates(world);
});

Then(
  "vejo o aviso de que o pedido do revisor ainda não virou versão da spec",
  async ({ world }) => {
    const attempt = world.data.gatesAttempt as { isError: boolean; text: string };
    expect(attempt.isError).toBe(true);
    expect(attempt.text).toContain(
      `O pedido do revisor ${REVIEWER} ainda não virou versão da spec. Rode /issue-pilot:dev --id ${KEY}.`,
    );
  },
);

Given(
  "a regra blocker {string} na versão {int}",
  async ({ world }, title: string, version: number) => {
    expect(title).toBe(BLOCKER_RULE);
    await createRuleAtVersion(world, title, "blocker", version);
  },
);

When("o revisor pede para logar o CPF do cliente", async ({ world }) => {
  await review(world, "changes_requested", REVIEW_AGAINST_RULE);
});

Then("o feedback do revisor é recusado citando a regra", async ({ world }) => {
  await waitReviewerFeedback(world);
  const feedback = await reviewerFeedback(world);
  expect(feedback.outcome).toBe("rejected_conflict");
  expect(feedback.conflicts).toEqual([
    expect.objectContaining({ source: "rule", ruleTitle: BLOCKER_RULE, ruleVersion: 3 }),
  ]);
});

Then("a tarefa continua em {string} sem delta", async ({ world }, state: string) => {
  expect(await issueState(world)).toBe(state);
  const feedback = await reviewerFeedback(world);
  expect(feedback).toMatchObject({ pendingApplication: false, resultingSpecVersion: null });
  expect((await pullRequestRow(world))!.state).toBe("changes_requested");
});

Then("o status mostra o pedido do revisor em conflito com a regra", async ({ world }) => {
  expect(await run(world, "get_issue_status", { issueKey: KEY })).toContain(
    `O pedido do revisor ${REVIEWER} conflita com a regra "${BLOCKER_RULE}" (v3). Responda ao revisor no PR.`,
  );
});

// ── RF-024: reaproveitamento, fechamento e merge ──

Given(
  '"PAG-42" com PR aberto, de volta em "impl_review" depois das correções',
  async ({ world }) => {
    await inCodeReview(world);
    world.data.firstPullRequest = await githubPullRequest(world);
    await review(world, "changes_requested", REVIEW_OK);
    await waitReviewerFeedback(world);
    await backToImplReview(world);
  },
);

Then(
  "a branch é enviada e o mesmo PR volta a draft com a descrição atualizada",
  async ({ world }) => {
    const first = world.data.firstPullRequest as { number: number; body: string };
    const session = await cli(world);
    expect((await githubStore(world)).branchHead(BRANCH)).toBe(session.headCommit());
    const store = await githubStore(world);
    expect(store.pullRequests()).toHaveLength(1);
    const pull = await githubPullRequest(world);
    expect(pull).toMatchObject({ number: first.number, draft: true, state: "open" });
    expect(pull.body).not.toBe(first.body);
    const spec = (await specOf(world, KEY))!;
    expect(pull.body).toContain(`Spec v${spec.currentVersion} em`);
    expect((await pullRequestRow(world))!.state).toBe("draft");
    // O comentário do PR não se repete no reaproveitamento. Ele sai 5 s depois da abertura (`issue.comment`):
    // espera o primeiro chegar antes de contar.
    await waitCommentWith(world, ["PR aberto para revisão: "]);
    const { tenant } = await intakeSetup(world);
    const comments = world
      .jiraComments(tenant, KEY)
      .filter((comment) => comment.body.startsWith("PR aberto para revisão: "));
    expect(comments).toHaveLength(1);
  },
);

When("o PR é fechado sem merge", async ({ world }) => {
  await pullRequestEvent(world, "closed");
});

Then(
  "a tarefa chega a {string} com o motivo {string}",
  async ({ world }, state: string, reason: string) => {
    await waitIssueState(world, state);
    expect((await pullRequestRow(world))!.state).toBe("closed");
    const { tenant } = await intakeSetup(world);
    const transitions = await world.issueEvents(
      tenant,
      world.data.issueId as string,
      "issue.transitioned",
    );
    expect(transitions.at(-1)).toMatchObject({
      actor_type: "webhook",
      to_state: state,
      payload: { trigger: "pull_request", reason: "pr_closed_unmerged" },
    });
    expect(await run(world, "get_issue_status", { issueKey: KEY })).toContain(reason);
  },
);

When("o PR é mergeado", async ({ world }) => {
  await pullRequestEvent(world, "merged");
});

Then(
  "a tarefa chega a {string} e o Jira recebe o status mapeado de {string}",
  async ({ world }, state: string, mapped: string) => {
    await waitIssueState(world, state);
    expect((await pullRequestRow(world))!.state).toBe("merged");
    const { tenant } = await intakeSetup(world);
    await expect
      .poll(
        async () =>
          (
            await world.issueEvents(tenant, world.data.issueId as string, "issue.external_synced")
          ).at(-1)?.payload.state,
        { timeout: INTAKE_TIMEOUT, message: "o Jira não recebeu o status da tarefa concluída" },
      )
      .toBe(mapped);
  },
);

When("o revisor aprova o PR", async ({ world }) => {
  await review(world, "approved", "Tudo certo.");
});

Then(
  "o PR fica {string} e a tarefa continua em {string}",
  async ({ world }, prState: string, state: string) => {
    await expect
      .poll(async () => (await pullRequestRow(world))!.state, { timeout: INTAKE_TIMEOUT })
      .toBe(prState);
    expect(await issueState(world)).toBe(state);
  },
);

When('outro revisor envia "Request changes"', async ({ world }) => {
  world.data.feedbackCount = (await feedbacksOf(world)).length;
  await review(world, "changes_requested", "Também quero outro nome para a fila.");
});

Then(
  "nenhum feedback novo é criado e a tarefa continua em {string}",
  async ({ world }, state: string) => {
    await expect
      .poll(async () => (await pullRequestRow(world))!.pending_review_login, {
        timeout: INTAKE_TIMEOUT,
        message: "a revisão nova não ficou registrada no PR",
      })
      .toBe(REVIEWER);
    expect(await feedbacksOf(world)).toHaveLength(world.data.feedbackCount as number);
    expect(await issueState(world)).toBe(state);
  },
);

Then("o status avisa da revisão nova", async ({ world }) => {
  expect(await run(world, "get_issue_status", { issueKey: KEY })).toContain(
    `Há uma revisão nova de ${REVIEWER} no PR: ${world.data.reviewUrl as string}.`,
  );
});
