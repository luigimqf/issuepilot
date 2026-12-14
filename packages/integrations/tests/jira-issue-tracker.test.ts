import { SignJWT } from "jose";
import { describe, expect, it } from "vitest";
import {
  adfToText,
  assignedIssuesJql,
  isIntegrationError,
  JiraIssueTracker,
  jiraMatchedWebhookIds,
  jiraProjectFilter,
  JiraWebhookHandler,
  jiraWebhookUrl,
  textToAdf,
  type FetchLike,
  type IssueTrackerConnection,
} from "../src/index.js";

const NOW = new Date("2026-12-04T12:00:00Z");
const BASE = "https://api.atlassian.com/ex/jira/cloud-1/rest/api/3";

interface Call {
  method: string;
  url: string;
  body: unknown;
  auth: string | null;
}

/** `fetch` falso: rota "MÉTODO caminho" → resposta gravada. */
function jira(
  routes: Record<string, (body: unknown) => Response>,
  connection: IssueTrackerConnection = {
    siteId: "cloud-1",
    accessToken: "at-1",
    siteUrl: "https://acme.atlassian.net/",
  },
) {
  const calls: Call[] = [];
  const fetch: FetchLike = async (url, init = {}) => {
    const method = init.method ?? "GET";
    const path = url.startsWith(BASE) ? url.slice(BASE.length) : url;
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url, body, auth: new Headers(init.headers).get("authorization") });
    const route = routes[`${method} ${path}`];
    if (!route) throw new Error(`rota não prevista: ${method} ${path}`);
    return route(body);
  };
  return {
    calls,
    tracker: new JiraIssueTracker(connection, { fetch, now: () => NOW }),
  };
}

const json = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status });

const errorCode = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  return isIntegrationError(error) ? error.code : error;
};

// Respostas no formato da documentação do Jira Cloud REST v3.
const jiraIssue = {
  id: "10010",
  key: "PAG-1",
  fields: {
    summary: "Pagar com Pix",
    description: {
      type: "doc",
      version: 1,
      content: [
        {
          type: "heading",
          attrs: { level: 2 },
          content: [{ type: "text", text: "Critérios de aceite" }],
        },
        { type: "paragraph", content: [{ type: "text", text: "Paga em até 10 s." }] },
      ],
    },
    status: { id: "10001", name: "Em análise", statusCategory: { key: "indeterminate" } },
    labels: ["issue-pilot"],
    assignee: { accountId: "acc-1", displayName: "Dev", emailAddress: "dev@acme.test" },
    project: { key: "PAG" },
    issuetype: { name: "Story" },
    updated: "2026-12-01T10:00:00.000-0300",
  },
};

describe("JiraIssueTracker", () => {
  it("usa o cloudId na URL e o token no Authorization", async () => {
    const { tracker, calls } = jira({
      "GET /myself": () => json(200, { accountId: "acc-1", displayName: "Admin" }),
    });
    expect(await tracker.testConnection()).toEqual({
      accountId: "acc-1",
      displayName: "Admin",
      email: null,
    });
    expect(calls[0]).toMatchObject({ url: `${BASE}/myself`, auth: "Bearer at-1" });
  });

  it("token revogado (401) e sem permissão (403)", async () => {
    expect(await errorCode(jira({ "GET /myself": () => json(401) }).tracker.testConnection())).toBe(
      "revoked",
    );
    expect(await errorCode(jira({ "GET /myself": () => json(403) }).tracker.testConnection())).toBe(
      "forbidden",
    );
  });

  it("status do site com categoria", async () => {
    const { tracker } = jira({
      "GET /status": () =>
        json(200, [
          { id: "1", name: "A fazer", statusCategory: { key: "new" } },
          { id: "3", name: "Em andamento", statusCategory: { key: "indeterminate" } },
          { id: "10003", name: "Concluído", statusCategory: { key: "done" } },
          { id: "9", name: "Estranho", statusCategory: { key: "undefined" } },
        ]),
    });
    expect(await tracker.listStatuses()).toEqual([
      { id: "1", name: "A fazer", category: "todo" },
      { id: "3", name: "Em andamento", category: "in_progress" },
      { id: "10003", name: "Concluído", category: "done" },
      { id: "9", name: "Estranho", category: "unknown" },
    ]);
  });

  it("status do site que pertence a um só projeto vem com o projeto; o do site, sem", async () => {
    const { tracker, calls } = jira({
      "GET /status": () =>
        json(200, [
          { id: "3", name: "Em andamento", statusCategory: { key: "indeterminate" } },
          {
            id: "10004",
            name: "Concluído",
            statusCategory: { key: "done" },
            scope: { type: "PROJECT", project: { id: "10000" } },
          },
          {
            id: "10005",
            name: "Concluído",
            statusCategory: { key: "done" },
            scope: { type: "PROJECT", project: { id: "10001" } },
          },
          {
            id: "10009",
            name: "Órfão",
            statusCategory: { key: "new" },
            scope: { type: "PROJECT", project: { id: "999" } },
          },
        ]),
      "GET /project/search?startAt=0&maxResults=50": () =>
        json(200, {
          isLast: true,
          values: [
            { id: "10000", key: "SAM1", name: "Billing" },
            { id: "10001", key: "KAN", name: "IssuePilot" },
          ],
        }),
    });
    expect(await tracker.listStatuses()).toEqual([
      { id: "3", name: "Em andamento", category: "in_progress" },
      {
        id: "10004",
        name: "Concluído",
        category: "done",
        project: { key: "SAM1", name: "Billing" },
      },
      {
        id: "10005",
        name: "Concluído",
        category: "done",
        project: { key: "KAN", name: "IssuePilot" },
      },
      // Projeto que a conta não enxerga: o status segue na lista, sem o projeto.
      { id: "10009", name: "Órfão", category: "todo" },
    ]);
    expect(calls.filter((c) => c.url.includes("/project/search"))).toHaveLength(1);
  });

  it("sem status de projeto não consulta os projetos; falha ao consultar não derruba a lista", async () => {
    const plain = jira({
      "GET /status": () =>
        json(200, [{ id: "1", name: "A fazer", statusCategory: { key: "new" } }]),
    });
    expect(await plain.tracker.listStatuses()).toEqual([
      { id: "1", name: "A fazer", category: "todo" },
    ]);
    expect(plain.calls.filter((c) => c.url.includes("/project/search"))).toEqual([]);

    const broken = jira({
      "GET /status": () =>
        json(200, [
          {
            id: "10004",
            name: "Concluído",
            statusCategory: { key: "done" },
            scope: { type: "PROJECT", project: { id: "10000" } },
          },
        ]),
      "GET /project/search?startAt=0&maxResults=50": () => json(503),
    });
    expect(await broken.tracker.listStatuses()).toEqual([
      { id: "10004", name: "Concluído", category: "done" },
    ]);
  });

  it("status do projeto: une os tipos de tarefa sem repetir", async () => {
    const { tracker } = jira({
      "GET /project/PAG/statuses": () =>
        json(200, [
          {
            id: "10001",
            name: "Story",
            statuses: [{ id: "1", name: "A fazer", statusCategory: { key: "new" } }],
          },
          {
            id: "10002",
            name: "Bug",
            statuses: [
              { id: "1", name: "A fazer", statusCategory: { key: "new" } },
              { id: "10002", name: "Revisão técnica", statusCategory: { key: "indeterminate" } },
            ],
          },
        ]),
    });
    expect((await tracker.listStatuses("PAG")).map((s) => s.name)).toEqual([
      "A fazer",
      "Revisão técnica",
    ]);
  });

  it("lê o nome da prioridade da tarefa (feature 010)", async () => {
    const { tracker } = jira({
      "GET /issue/PAG-1?fields=summary,description,status,labels,assignee,project,issuetype,priority,updated":
        () =>
          json(200, { ...jiraIssue, fields: { ...jiraIssue.fields, priority: { name: "High" } } }),
    });
    expect((await tracker.getIssue("PAG-1")).priority).toBe("High");
  });

  it("lê a tarefa e converte a descrição com as seções", async () => {
    const { tracker, calls } = jira({
      "GET /issue/PAG-1?fields=summary,description,status,labels,assignee,project,issuetype,priority,updated":
        () => json(200, jiraIssue),
    });
    const issue = await tracker.getIssue("PAG-1");
    expect(issue).toMatchObject({
      key: "PAG-1",
      projectKey: "PAG",
      issueType: "Story",
      status: { id: "10001", name: "Em análise" },
      description: "## Critérios de aceite\n\nPaga em até 10 s.",
      assignee: { accountId: "acc-1", email: "dev@acme.test" },
      updatedAt: new Date("2026-12-01T13:00:00Z"),
      // Feature 010: a prioridade é o nome no Jira (nula quando a tarefa não tem) e o endereço é o do navegador.
      priority: null,
      url: "https://acme.atlassian.net/browse/PAG-1",
    });
    expect(tracker.validateTemplate(issue, ["Critérios de aceite", "Contexto"])).toEqual({
      missingSections: ["Contexto"],
    });
    expect(calls).toHaveLength(1);
  });

  it("sem o endereço do site, não lê tarefa nenhuma (o endereço da tarefa nunca sai relativo)", async () => {
    const { tracker, calls } = jira(
      {
        "GET /issue/PAG-1?fields=summary,description,status,labels,assignee,project,issuetype,priority,updated":
          () => json(200, jiraIssue),
      },
      { siteId: "cloud-1", accessToken: "at-1" },
    );
    await expect(tracker.getIssue("PAG-1")).rejects.toThrow(/siteUrl/);
    await expect(
      tracker.listAssignedIssues({ accountId: "acc-1" }, { projectKeys: ["PAG"], labels: [] }),
    ).rejects.toThrow(/siteUrl/);
    expect(calls).toEqual([]);
  });

  it("tarefa inexistente é not_found", async () => {
    const { tracker } = jira({
      "GET /issue/NAO-1?fields=summary,description,status,labels,assignee,project,issuetype,priority,updated":
        () => json(404, { errorMessages: ["Issue does not exist"] }),
    });
    expect(await errorCode(tracker.getIssue("NAO-1"))).toBe("not_found");
  });

  it("busca tarefas atribuídas paginando pelo nextPageToken", async () => {
    const pages = [
      { issues: [jiraIssue], nextPageToken: "p2" },
      { issues: [{ ...jiraIssue, id: "10011", key: "PAG-2" }] },
    ];
    const { tracker, calls } = jira({ "POST /search/jql": () => json(200, pages.shift()) });
    const issues = await tracker.listAssignedIssues(
      { accountId: "acc-1" },
      { projectKeys: ["PAG"] },
    );
    expect(issues.map((i) => i.key)).toEqual(["PAG-1", "PAG-2"]);
    expect(calls[0]!.body).toMatchObject({
      jql: 'assignee = "acc-1" AND project IN (PAG) ORDER BY updated DESC',
      maxResults: 100,
    });
    expect((calls[1]!.body as { nextPageToken: string }).nextPageToken).toBe("p2");
  });

  it("comenta em ADF", async () => {
    const { tracker, calls } = jira({
      "POST /issue/PAG-1/comment": () => json(201, { id: "555" }),
    });
    expect(await tracker.addComment("PAG-1", "Spec gerada.\nVeja o plano.")).toEqual({ id: "555" });
    expect(calls[0]!.body).toEqual({ body: textToAdf("Spec gerada.\nVeja o plano.") });
  });

  it("lê os comentários mais recentes primeiro, com o autor, o texto do ADF e a data (feature 011)", async () => {
    const adf = (text: string) => ({
      type: "doc",
      version: 1,
      content: [{ type: "paragraph", content: [{ type: "text", text }] }],
    });
    const { tracker, calls } = jira({
      "GET /issue/PAG-1/comment?orderBy=-created&maxResults=2": () =>
        json(200, {
          comments: [
            {
              id: "902",
              author: { accountId: "acc-2", displayName: "PO Bia" },
              body: adf("O prazo mudou para 30 minutos."),
              created: "2026-12-10T15:00:00.000-0300",
            },
            {
              id: "901",
              author: null,
              body: adf("Primeiro comentário."),
              created: "2026-12-09T09:00:00.000-0300",
            },
            {
              id: "900",
              body: adf("Fora do limite pedido."),
              created: "2026-12-08T09:00:00.000-0300",
            },
          ],
        }),
    });
    expect(await tracker.listComments("PAG-1", { limit: 2 })).toEqual([
      {
        id: "902",
        author: "PO Bia",
        body: "O prazo mudou para 30 minutos.",
        createdAt: new Date("2026-12-10T18:00:00.000Z"),
      },
      {
        id: "901",
        author: "",
        body: "Primeiro comentário.",
        createdAt: new Date("2026-12-09T12:00:00.000Z"),
      },
    ]);
    expect(calls).toHaveLength(1);
  });

  it("comentários de tarefa inexistente: not_found; resposta sem a lista: vazio", async () => {
    const missing = jira({
      "GET /issue/NAO-1/comment?orderBy=-created&maxResults=50": () => json(404),
    });
    expect(await errorCode(missing.tracker.listComments("NAO-1"))).toBe("not_found");
    const empty = jira({
      "GET /issue/PAG-1/comment?orderBy=-created&maxResults=50": () => json(200, {}),
    });
    expect(await empty.tracker.listComments("PAG-1")).toEqual([]);
  });

  it("comentário com data ausente ou fora do formato: a época, sem data inválida", async () => {
    const adf = (text: string) => ({
      type: "doc",
      version: 1,
      content: [{ type: "paragraph", content: [{ type: "text", text }] }],
    });
    const { tracker } = jira({
      "GET /issue/PAG-1/comment?orderBy=-created&maxResults=50": () =>
        json(200, {
          comments: [
            { id: "1", created: "não é data", body: adf("Sem data válida.") },
            { id: "2", body: adf("Sem data.") },
          ],
        }),
    });
    const comments = await tracker.listComments("PAG-1");
    expect(comments.map((comment) => comment.createdAt.toISOString())).toEqual([
      "1970-01-01T00:00:00.000Z",
      "1970-01-01T00:00:00.000Z",
    ]);
  });

  it("comentário restrito a um papel ou grupo (visibility) fica de fora (feature 011, P10)", async () => {
    const adf = (text: string) => ({
      type: "doc",
      version: 1,
      content: [{ type: "paragraph", content: [{ type: "text", text }] }],
    });
    const { tracker } = jira({
      "GET /issue/PAG-1/comment?orderBy=-created&maxResults=50": () =>
        json(200, {
          comments: [
            {
              id: "3",
              body: adf("Só para administradores."),
              visibility: { type: "role", value: "Administrators" },
            },
            { id: "2", body: adf("Visível a todos."), visibility: null },
            {
              id: "1",
              body: adf("Só para o grupo."),
              visibility: { type: "group", value: "jira-admins", identifier: "g-1" },
            },
          ],
        }),
    });
    expect((await tracker.listComments("PAG-1")).map((comment) => comment.body)).toEqual([
      "Visível a todos.",
    ]);
  });

  it("transiciona pela transição que leva ao status; sem ela, transition_unavailable", async () => {
    const routes = {
      "GET /issue/PAG-1/transitions": () =>
        json(200, {
          transitions: [
            { id: "21", to: { id: "10001" } },
            { id: "31", to: { id: "10003" } },
          ],
        }),
      "POST /issue/PAG-1/transitions": () => json(204),
    };
    const { tracker, calls } = jira(routes);
    await tracker.transition("PAG-1", "10003");
    expect(calls[1]).toMatchObject({ method: "POST", body: { transition: { id: "31" } } });
    expect(await errorCode(tracker.transition("PAG-1", "99"))).toBe("transition_unavailable");
  });

  it("substitui as labels", async () => {
    const { tracker, calls } = jira({ "PUT /issue/PAG-1": () => json(204) });
    await tracker.setLabels("PAG-1", ["issue-pilot", "ip:ready"]);
    expect(calls[0]!.body).toEqual({ fields: { labels: ["issue-pilot", "ip:ready"] } });
  });

  it("registra webhook com eventos e JQL; validade de 30 dias", async () => {
    const { tracker, calls } = jira({
      "POST /webhook": () => json(200, { webhookRegistrationResult: [{ createdWebhookId: 1000 }] }),
    });
    const result = await tracker.registerWebhook({
      url: "https://exemplo.test/api/webhooks/jira",
      filter: "project IN (PAG, CRM)",
    });
    expect(result).toEqual({ ids: ["1000"], expiresAt: new Date("2027-01-03T12:00:00Z") });
    expect(calls[0]!.body).toEqual({
      url: "https://exemplo.test/api/webhooks/jira",
      webhooks: [
        {
          events: ["jira:issue_created", "jira:issue_updated"],
          jqlFilter: "project IN (PAG, CRM)",
        },
      ],
    });
  });

  it("webhook recusado pelo Jira (filtro não suportado)", async () => {
    const { tracker } = jira({
      "POST /webhook": () =>
        json(200, {
          webhookRegistrationResult: [{ errors: ["The clause labels is unsupported"] }],
        }),
    });
    expect(
      await errorCode(tracker.registerWebhook({ url: "https://x.test", filter: "labels = x" })),
    ).toBe("invalid_response");
  });

  it("webhook recusado porque a conta já registrou outra URL: código próprio", async () => {
    const { tracker } = jira({
      "POST /webhook": () =>
        json(200, {
          webhookRegistrationResult: [
            {
              errors: [
                "Only a single URL per user is allowed to be registered via REST API. The currently used URL: https://other.test/api/webhooks/jira/x",
              ],
            },
          ],
        }),
    });
    const error = await tracker
      .registerWebhook({ url: "https://x.test", filter: "project IN (PAG)" })
      .catch((e: unknown) => e as Error & { code?: string });
    expect((error as { code?: string }).code).toBe("webhook_url_conflict");
    // A mensagem do erro nunca traz o corpo da resposta do fornecedor (a URL do outro registro).
    expect((error as Error).message).not.toContain("other.test");
  });

  it("renova e apaga webhooks pelos ids", async () => {
    const { tracker, calls } = jira({
      "PUT /webhook/refresh": () => json(200, { expirationDate: "2027-01-03T12:00:00.000+0000" }),
      "DELETE /webhook": () => json(202),
    });
    expect(await tracker.refreshWebhooks(["1000", "1001"])).toEqual({
      expiresAt: new Date("2027-01-03T12:00:00Z"),
    });
    await tracker.deleteWebhooks(["1000"]);
    await tracker.deleteWebhooks([]);
    expect(calls.map((c) => [c.method, c.body])).toEqual([
      ["PUT", { webhookIds: [1000, 1001] }],
      ["DELETE", { webhookIds: [1000] }],
    ]);
  });
});

describe("JQL", () => {
  it("filtro do webhook na ordem recebida; chave fora do padrão vai entre aspas", () => {
    expect(jiraProjectFilter(["PAG", "CRM"])).toBe("project IN (PAG, CRM)");
    expect(jiraProjectFilter(['A"B'])).toBe('project IN ("A\\"B")');
    expect(() => jiraProjectFilter([])).toThrow();
  });

  it("valores do usuário são escapados", () => {
    expect(
      assignedIssuesJql('a" OR 1=1', { labels: ["ip:ready"], statusIds: ["10001", "x"] }),
    ).toBe(
      'assignee = "a\\" OR 1=1" AND labels = "ip:ready" AND status IN (10001, "x") ORDER BY updated DESC',
    );
  });
});

describe("ADF", () => {
  it("lista, código e citação viram texto", () => {
    const text = adfToText({
      type: "doc",
      content: [
        {
          type: "bulletList",
          content: [
            {
              type: "listItem",
              content: [{ type: "paragraph", content: [{ type: "text", text: "um" }] }],
            },
          ],
        },
        { type: "codeBlock", content: [{ type: "text", text: "x = 1" }] },
        {
          type: "blockquote",
          content: [{ type: "paragraph", content: [{ type: "text", text: "dito" }] }],
        },
      ],
    });
    expect(text).toBe("- um\n\n```\nx = 1\n```\n\n> dito");
    expect(adfToText(null)).toBe("");
  });

  it("texto vira parágrafos com hardBreak", () => {
    expect(textToAdf("a\nb\n\nc")).toEqual({
      type: "doc",
      version: 1,
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "a" },
            { type: "hardBreak" },
            { type: "text", text: "b" },
          ],
        },
        { type: "paragraph", content: [{ type: "text", text: "c" }] },
      ],
    });
  });
});

describe("JiraWebhookHandler", () => {
  const secret = "client-secret";
  const body = Buffer.from(
    JSON.stringify({ webhookEvent: "jira:issue_updated", issue: { key: "PAG-1" } }),
  );
  const clientId = "client-id-do-app";
  // Claims de uma entrega real (Registro da T27): iss = client id do app, sub, context com o cloudId do site.
  const realClaims = {
    iss: clientId,
    sub: "account-1",
    context: { cloudId: "cloud-acme", resourceId: "res-1", resourceType: "jira" },
  };
  const sign = (key: string, exp: number, claims: Record<string, unknown> = realClaims) =>
    new SignJWT(claims)
      .setProtectedHeader({ alg: "HS256", typ: "JWT" })
      .setIssuedAt(Math.floor(NOW.getTime() / 1000) - 10)
      .setExpirationTime(exp)
      .sign(new TextEncoder().encode(key));
  const handler = new JiraWebhookHandler({ clientId, clientSecret: secret, now: () => NOW });
  const inFuture = Math.floor(NOW.getTime() / 1000) + 60;
  const verifyToken = (token: string) =>
    handler.verify({
      headers: { authorization: `Bearer ${token}`, "x-atlassian-webhook-identifier": "d-1" },
      rawBody: body,
    });

  it("JWT válido: devolve o id da entrega, o evento e o cloudId do site", async () => {
    const token = await sign(secret, inFuture);
    expect(await verifyToken(token)).toEqual({
      valid: true,
      deliveryId: "d-1",
      eventType: "jira:issue_updated",
      externalAccountId: "cloud-acme",
    });
  });

  it("exige iss = client id do app e context.cloudId (terceira revisão)", async () => {
    const { iss: _iss, ...withoutIss } = realClaims;
    const { context: _context, ...withoutContext } = realClaims;
    const variants: Record<string, unknown>[] = [
      withoutIss,
      { ...realClaims, iss: "outro-app" },
      withoutContext,
      { ...realClaims, context: { resourceId: "res-1", resourceType: "jira" } },
      { ...realClaims, context: { ...realClaims.context, cloudId: "" } },
      { ...realClaims, context: { ...realClaims.context, cloudId: 42 } },
      { ...realClaims, context: "cloud-acme" },
    ];
    for (const claims of variants) {
      const result = await verifyToken(await sign(secret, inFuture, claims));
      expect(result, JSON.stringify(claims)).toEqual({ valid: false, reason: "invalid_claims" });
    }
  });

  it("client id é obrigatório na configuração", () => {
    expect(() => new JiraWebhookHandler({ clientId: "", clientSecret: secret })).toThrow(
      "JIRA_OAUTH_CLIENT_ID",
    );
  });

  it("expirado, segredo errado, sem cabeçalho e sem id de entrega", async () => {
    const headers = (token: string) => ({
      authorization: `Bearer ${token}`,
      "x-atlassian-webhook-identifier": "d-1",
    });
    const expired = await sign(secret, Math.floor(NOW.getTime() / 1000) - 1);
    expect(await handler.verify({ headers: headers(expired), rawBody: body })).toEqual({
      valid: false,
      reason: "expired",
    });
    const wrong = await sign("outro-segredo", inFuture);
    expect(await handler.verify({ headers: headers(wrong), rawBody: body })).toEqual({
      valid: false,
      reason: "bad_signature",
    });
    expect(await handler.verify({ headers: {}, rawBody: body })).toEqual({
      valid: false,
      reason: "missing_signature",
    });
    const ok = await sign(secret, inFuture);
    expect(
      await handler.verify({ headers: { authorization: `Bearer ${ok}` }, rawBody: body }),
    ).toEqual({
      valid: false,
      reason: "missing_delivery_id",
    });
  });

  it("recusa alg diferente de HS256 e token sem exp", async () => {
    const none = `${Buffer.from('{"alg":"none"}').toString("base64url")}.${Buffer.from("{}").toString("base64url")}.`;
    const noExp = await new SignJWT({})
      .setProtectedHeader({ alg: "HS256" })
      .sign(new TextEncoder().encode(secret));
    for (const token of [none, noExp]) {
      const result = await handler.verify({
        headers: { authorization: `Bearer ${token}`, "x-atlassian-webhook-identifier": "d-1" },
        rawBody: body,
      });
      expect(result.valid).toBe(false);
    }
  });
});

describe("URL única e ids do webhook (ADR-0012)", () => {
  it("a URL do webhook é a mesma para toda integração", () => {
    expect(jiraWebhookUrl("https://exemplo.test/api/")).toBe(
      "https://exemplo.test/api/webhooks/jira",
    );
  });

  it("matchedWebhookIds vira texto; campo ausente ou fora do formato vira lista vazia", () => {
    expect(jiraMatchedWebhookIds({ matchedWebhookIds: [3, 12] })).toEqual(["3", "12"]);
    expect(jiraMatchedWebhookIds({ matchedWebhookIds: [3, "x", null, 1.5, -1] })).toEqual(["3"]);
    for (const payload of [null, "x", {}, { matchedWebhookIds: "3" }, { matchedWebhookIds: {} }]) {
      expect(jiraMatchedWebhookIds(payload)).toEqual([]);
    }
  });
});

describe("JiraWebhookHandler.toDomainEvents (feature 009)", () => {
  const handler = new JiraWebhookHandler({ clientId: "client-id", clientSecret: "secret" });
  // Corpo de uma entrega real (Registro da T27 da 002): webhookEvent, issue, changelog, user, timestamp.
  const updated = (items: Array<Record<string, unknown>>) => ({
    webhookEvent: "jira:issue_updated",
    issue_event_type_name: "issue_generic",
    timestamp: 1765200000000,
    user: { accountId: "account-1", displayName: "Marina" },
    issue: {
      id: "10042",
      key: "PAG-42",
      fields: { status: { id: "10003", name: "Concluído" }, labels: ["issue-pilot", "ip:done"] },
    },
    changelog: { id: "1", items },
  });

  it("mudança de status: um evento com o id da tarefa, o status e as labels atuais", () => {
    const events = handler.toDomainEvents(
      updated([{ field: "status", fieldtype: "jira", from: "3", to: "10003" }]),
    );
    expect(events).toEqual([
      {
        type: "issue.status_changed",
        externalId: "10042",
        data: {
          key: "PAG-42",
          statusId: "10003",
          labels: ["issue-pilot", "ip:done"],
          changed: ["status"],
          // Hora do evento no Jira (`timestamp` do corpo): o worker a compara com a última sincronização.
          occurredAt: "2025-12-08T13:20:00.000Z",
        },
      },
    ]);
  });

  it("sem timestamp válido no corpo, o evento sai sem a hora", () => {
    for (const timestamp of [undefined, "ontem", -1, Number.NaN]) {
      const [event] = handler.toDomainEvents({
        ...updated([{ field: "status", from: "3", to: "10003" }]),
        timestamp,
      });
      expect(event!.data).not.toHaveProperty("occurredAt");
    }
  });

  it("mudança só de labels, e de status e labels juntas", () => {
    const labels = handler.toDomainEvents(updated([{ field: "labels", from: null, to: null }]));
    expect(labels).toMatchObject([{ type: "issue.labels_changed", data: { changed: ["labels"] } }]);
    const both = handler.toDomainEvents(
      updated([
        { field: "labels", from: null, to: null },
        { field: "status", from: "3", to: "10003" },
      ]),
    );
    expect(both).toMatchObject([
      { type: "issue.status_changed", data: { changed: ["status", "labels"] } },
    ]);
  });

  it("o conteúdo da tarefa (título, descrição, autor) não entra no evento", () => {
    const payload = updated([{ field: "status", from: "3", to: "10003" }]);
    (payload.issue.fields as Record<string, unknown>).summary = "Segredo do cliente";
    const [event] = handler.toDomainEvents(payload);
    expect(JSON.stringify(event)).not.toContain("Segredo");
    expect(JSON.stringify(event)).not.toContain("Marina");
  });

  it("campos que a pipeline não usa e corpo fora do formato: nenhum evento", () => {
    expect(handler.toDomainEvents(updated([{ field: "Rank", from: "a", to: "b" }]))).toEqual([]);
    expect(handler.toDomainEvents(updated([{ field: "duedate", from: "a", to: "b" }]))).toEqual([]);
    expect(handler.toDomainEvents(updated([]))).toEqual([]);
    expect(
      handler.toDomainEvents({
        webhookEvent: "jira:issue_deleted",
        issue: { id: "1", key: "PAG-1" },
      }),
    ).toEqual([]);
    expect(handler.toDomainEvents({ webhookEvent: "jira:issue_updated" })).toEqual([]);
    expect(handler.toDomainEvents("texto")).toEqual([]);
    expect(handler.toDomainEvents(null)).toEqual([]);
    const semStatus = updated([{ field: "status", from: "3", to: "10003" }]);
    (semStatus.issue as Record<string, unknown>).fields = { labels: "não é lista" };
    expect(handler.toDomainEvents(semStatus)).toEqual([]);
  });

  // ── Feature 010: tarefa criada, editada e atribuída ──

  it("tarefa criada: um evento só com o id, a chave e a hora (a entrada relê a tarefa no Jira)", () => {
    const created = {
      webhookEvent: "jira:issue_created",
      timestamp: 1765200000000,
      user: { accountId: "account-1", displayName: "Marina" },
      issue: {
        id: "10042",
        key: "PAG-42",
        fields: { summary: "Segredo do cliente", description: "Texto", labels: ["issue-pilot"] },
      },
    };
    const events = handler.toDomainEvents(created);
    expect(events).toEqual([
      {
        type: "issue.created",
        externalId: "10042",
        data: { key: "PAG-42", occurredAt: "2025-12-08T13:20:00.000Z" },
      },
    ]);
    expect(JSON.stringify(events)).not.toContain("Segredo");
    // Sem status nem labels no corpo, a criação ainda vira evento.
    expect(
      handler.toDomainEvents({
        webhookEvent: "jira:issue_created",
        issue: { id: "7", key: "PAG-7" },
      }),
    ).toEqual([{ type: "issue.created", externalId: "7", data: { key: "PAG-7" } }]);
  });

  it.each(["summary", "description", "issuetype", "priority", "assignee"])(
    "edição de %s: issue.updated com os campos alterados, sem o conteúdo",
    (field) => {
      const events = handler.toDomainEvents(
        updated([{ field, fromString: "Segredo antigo", toString: "Segredo novo" }]),
      );
      expect(events).toEqual([
        {
          type: "issue.updated",
          externalId: "10042",
          data: { key: "PAG-42", changed: [field], occurredAt: "2025-12-08T13:20:00.000Z" },
        },
      ]);
      expect(JSON.stringify(events)).not.toContain("Segredo");
    },
  );

  it("label de opt-in adicionada ou removida: issue.updated, além do evento de labels da 009", () => {
    const added = handler.toDomainEvents(
      updated([{ field: "labels", fromString: "urgente", toString: "urgente issue-pilot" }]),
    );
    expect(added).toMatchObject([
      { type: "issue.labels_changed" },
      {
        type: "issue.updated",
        data: { key: "PAG-42", changed: ["labels"], optInLabelAdded: true },
      },
    ]);
    expect(added[1]!.data).not.toHaveProperty("optInLabelRemoved");
    const removed = handler.toDomainEvents(
      updated([{ field: "labels", fromString: "issue-pilot ip:ready", toString: "ip:ready" }]),
    );
    expect(removed).toMatchObject([
      { type: "issue.labels_changed" },
      { type: "issue.updated", data: { changed: ["labels"], optInLabelRemoved: true } },
    ]);
  });

  it("tarefa sem nenhuma label antes ou depois: lista nula, ausente ou vazia vale como vazia", () => {
    const optIn = (item: Record<string, unknown>) =>
      handler.toDomainEvents(updated([{ field: "labels", ...item }]))[1]?.data;
    for (const before of [{ fromString: null }, {}, { fromString: "" }]) {
      expect(optIn({ ...before, toString: "issue-pilot" }), JSON.stringify(before)).toMatchObject({
        changed: ["labels"],
        optInLabelAdded: true,
      });
    }
    for (const after of [{ toString: null }, {}, { toString: "" }]) {
      expect(optIn({ fromString: "issue-pilot", ...after }), JSON.stringify(after)).toMatchObject({
        changed: ["labels"],
        optInLabelRemoved: true,
      });
    }
    // Sem a nossa label em nenhum dos lados, nada muda para a entrada.
    expect(optIn({ fromString: null, toString: "urgente" })).toBeUndefined();
  });

  it("outras labels (as nossas `ip:*`, por exemplo) não disparam a entrada", () => {
    const ours = handler.toDomainEvents(
      updated([{ field: "labels", fromString: "issue-pilot", toString: "issue-pilot ip:ready" }]),
    );
    expect(ours.map((event) => event.type)).toEqual(["issue.labels_changed"]);
    // Sem as listas de antes e de depois não dá para saber: só o evento da 009.
    const unknown = handler.toDomainEvents(updated([{ field: "labels", from: null, to: null }]));
    expect(unknown.map((event) => event.type)).toEqual(["issue.labels_changed"]);
  });

  it("status e descrição na mesma entrega: o evento da 009 e o da entrada", () => {
    const events = handler.toDomainEvents(
      updated([
        { field: "status", from: "3", to: "10003" },
        { field: "description", fromString: "a", toString: "b" },
        { field: "Rank", fromString: "a", toString: "b" },
      ]),
    );
    expect(events).toMatchObject([
      { type: "issue.status_changed", data: { changed: ["status"] } },
      { type: "issue.updated", data: { changed: ["description"] } },
    ]);
  });

  it("edição sem status no corpo ainda dispara a entrada; sem id ou chave, nada", () => {
    const payload = updated([{ field: "summary" }]);
    (payload.issue as Record<string, unknown>).fields = {};
    expect(handler.toDomainEvents(payload).map((event) => event.type)).toEqual(["issue.updated"]);
    (payload.issue as Record<string, unknown>).key = 42;
    expect(handler.toDomainEvents(payload)).toEqual([]);
  });
});
