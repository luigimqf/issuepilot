import { createHmac, generateKeyPairSync } from "node:crypto";
import { decodeProtectedHeader, jwtVerify } from "jose";
import { describe, expect, it } from "vitest";
import {
  flattenPermissions,
  GithubApp,
  GithubAuthProvider,
  GithubGitProvider,
  GithubWebhookHandler,
  isIntegrationError,
  type FetchLike,
} from "../src/index.js";

const NOW = new Date("2026-12-04T12:00:00Z");
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
// Como vem do .env: PKCS#1 numa linha só, com `\n` literais.
const ENV_PEM = privateKey
  .export({ type: "pkcs1", format: "pem" })
  .toString()
  .replace(/\n/g, "\\n");

interface Call {
  method: string;
  url: string;
  body: unknown;
  auth: string | null;
  headers: Headers;
}

function github(routes: Record<string, (call: Call) => Response>, now = () => NOW) {
  const calls: Call[] = [];
  const fetch: FetchLike = async (url, init = {}) => {
    const headers = new Headers(init.headers);
    const call: Call = {
      method: init.method ?? "GET",
      url,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
      auth: headers.get("authorization"),
      headers,
    };
    calls.push(call);
    const route = routes[`${call.method} ${url.replace(/^https:\/\/(api\.)?github\.com/, "")}`];
    if (!route) throw new Error(`rota não prevista: ${call.method} ${url}`);
    return route(call);
  };
  const app = new GithubApp({ appId: "123456", privateKey: ENV_PEM, fetch, now });
  return { app, calls };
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

const authConfig = { slug: "issue-pilot-dev", clientId: "Iv1.abc", clientSecret: "cs" };
const tokenRoute = {
  "POST /app/installations/42/access_tokens": () =>
    json(201, { token: "ghs_1", expires_at: "2026-12-04T13:00:00Z" }),
};

describe("GithubApp", () => {
  it("JWT do app RS256: iss = app id, iat 60 s antes, exp em 9 min", async () => {
    const { app } = github({});
    const jwt = await app.appJwt();
    expect(decodeProtectedHeader(jwt).alg).toBe("RS256");
    const { payload } = await jwtVerify(jwt, publicKey, { currentDate: NOW });
    const now = NOW.getTime() / 1000;
    expect(payload).toEqual({ iss: "123456", iat: now - 60, exp: now + 540 });
  });

  it("token de instalação fica em memória até 5 min antes de expirar", async () => {
    let clock = NOW;
    const { app, calls } = github(tokenRoute, () => clock);
    expect(await app.installationToken("42")).toBe("ghs_1");
    clock = new Date("2026-12-04T12:54:00Z");
    expect(await app.installationToken("42")).toBe("ghs_1");
    expect(calls).toHaveLength(1);
    clock = new Date("2026-12-04T12:56:00Z");
    await app.installationToken("42");
    expect(calls).toHaveLength(2);
    expect(calls[0]!.auth).toMatch(/^Bearer ey/);
    expect(calls[0]!.headers.get("user-agent")).toBe("issue-pilot");
  });

  it("instalação removida: o token é recusado como revoked", async () => {
    const { app } = github({ "POST /app/installations/42/access_tokens": () => json(404) });
    expect(await errorCode(app.installationToken("42"))).toBe("revoked");
  });

  it("chave privada inválida falha na construção, sem ecoar a chave", () => {
    expect(() => new GithubApp({ appId: "1", privateKey: "segredo-quebrado" })).toThrow(
      /GITHUB_APP_PRIVATE_KEY inválida/,
    );
    expect(() => new GithubApp({ appId: "1", privateKey: "segredo-quebrado" })).not.toThrow(
      /segredo-quebrado/,
    );
  });
});

describe("GithubAuthProvider", () => {
  const userToken = {
    "POST /login/oauth/access_token": () =>
      json(200, { access_token: "ghu_1", token_type: "bearer" }),
  };

  it("URL de instalação do app com state", () => {
    const { app } = github({});
    expect(new GithubAuthProvider(app, authConfig).installUrl("st-1")).toBe(
      "https://github.com/apps/issue-pilot-dev/installations/new?state=st-1",
    );
  });

  it("posse: troca o code e acha a instalação em /user/installations", async () => {
    const { app, calls } = github({
      ...userToken,
      "GET /user/installations?per_page=100&page=1": () =>
        json(200, {
          total_count: 2,
          installations: [
            { id: 7, account: { login: "outra" } },
            { id: 42, account: { login: "acme" } },
          ],
        }),
    });
    await new GithubAuthProvider(app, authConfig).verifyInstallationOwner("code-1", "42");
    expect(calls[0]!.body).toEqual({ client_id: "Iv1.abc", client_secret: "cs", code: "code-1" });
    expect(calls[1]!.auth).toBe("Bearer ghu_1");
  });

  it("instalação ausente em /user/installations → not_installation_owner", async () => {
    const { app } = github({
      ...userToken,
      "GET /user/installations?per_page=100&page=1": () =>
        json(200, { total_count: 1, installations: [{ id: 7 }] }),
    });
    expect(
      await errorCode(new GithubAuthProvider(app, authConfig).verifyInstallationOwner("c", "42")),
    ).toBe("not_installation_owner");
  });

  it("code inválido (200 com error) → revoked", async () => {
    const { app } = github({
      "POST /login/oauth/access_token": () => json(200, { error: "bad_verification_code" }),
    });
    expect(
      await errorCode(new GithubAuthProvider(app, authConfig).verifyInstallationOwner("c", "42")),
    ).toBe("revoked");
  });

  it("lê a instalação como o app: conta e permissões", async () => {
    const { app, calls } = github({
      "GET /app/installations/42": () =>
        json(200, {
          id: 42,
          account: { login: "acme", type: "Organization" },
          permissions: { contents: "write", pull_requests: "write", metadata: "read" },
        }),
    });
    expect(await new GithubAuthProvider(app, authConfig).getInstallation("42")).toEqual({
      id: "42",
      accountLogin: "acme",
      accountType: "Organization",
      grantedPermissions: [
        "contents:write",
        "contents:read",
        "pull_requests:write",
        "pull_requests:read",
        "metadata:read",
      ],
    });
    expect(calls[0]!.auth).toMatch(/^Bearer ey/);
  });

  it("desinstala com DELETE /app/installations/{id}", async () => {
    const { app, calls } = github({ "DELETE /app/installations/42": () => json(204) });
    await new GithubAuthProvider(app, authConfig).uninstall("42");
    expect(calls.map((c) => c.method)).toEqual(["DELETE"]);
  });

  it("flattenPermissions: admin implica write e read", () => {
    expect(flattenPermissions({ administration: "admin" })).toEqual([
      "administration:admin",
      "administration:write",
      "administration:read",
    ]);
  });
});

describe("GithubWebhookHandler", () => {
  // Vetor da documentação do GitHub ("Validating webhook deliveries").
  const handler = new GithubWebhookHandler("It's a Secret to Everybody");
  const rawBody = Buffer.from("Hello, World!");
  const signature = "sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17";

  it("assinatura da documentação confere", async () => {
    expect(
      await handler.verify({
        headers: {
          "x-hub-signature-256": signature,
          "x-github-delivery": "d-1",
          "x-github-event": "push",
        },
        rawBody,
      }),
    ).toEqual({ valid: true, deliveryId: "d-1", eventType: "push" });
  });

  it("corpo alterado, segredo errado, sem assinatura e sem id de entrega", async () => {
    const headers = { "x-hub-signature-256": signature, "x-github-delivery": "d-1" };
    expect(await handler.verify({ headers, rawBody: Buffer.from("Hello, World?") })).toEqual({
      valid: false,
      reason: "bad_signature",
    });
    const other = createHmac("sha256", "outro").update(rawBody).digest("hex");
    expect(
      await handler.verify({
        headers: { ...headers, "x-hub-signature-256": `sha256=${other}` },
        rawBody,
      }),
    ).toEqual({ valid: false, reason: "bad_signature" });
    expect(await handler.verify({ headers: {}, rawBody })).toEqual({
      valid: false,
      reason: "missing_signature",
    });
    expect(
      await handler.verify({ headers: { "x-hub-signature-256": "sha1=abc" }, rawBody }),
    ).toEqual({ valid: false, reason: "missing_signature" });
    expect(
      await handler.verify({ headers: { "x-hub-signature-256": signature }, rawBody }),
    ).toEqual({
      valid: false,
      reason: "missing_delivery_id",
    });
  });
});

describe("GithubGitProvider", () => {
  const provider = (routes: Record<string, (call: Call) => Response>) => {
    const { app, calls } = github({ ...tokenRoute, ...routes });
    return { git: new GithubGitProvider(app, { installationId: "42" }), calls };
  };

  it("lista os repositórios da instalação, paginando", async () => {
    const page1 = Array.from({ length: 100 }, (_, i) => ({
      id: i + 1,
      full_name: `acme/r${i + 1}`,
      default_branch: "main",
      private: true,
    }));
    const { git, calls } = provider({
      "GET /installation/repositories?per_page=100&page=1": () =>
        json(200, { total_count: 101, repositories: page1 }),
      "GET /installation/repositories?per_page=100&page=2": () =>
        json(200, {
          total_count: 101,
          repositories: [
            { id: 101, full_name: "acme/pagamentos", default_branch: "develop", private: false },
          ],
        }),
    });
    const repos = await git.listRepositories();
    expect(repos).toHaveLength(101);
    expect(repos[100]).toEqual({
      id: "101",
      fullName: "acme/pagamentos",
      defaultBranch: "develop",
      private: false,
    });
    expect(calls[1]!.auth).toBe("Bearer ghs_1");
  });

  it("lê arquivo em base64; ausente é null", async () => {
    const { git } = provider({
      "GET /repos/acme/pagamentos/contents/docs/CLAUDE.md?ref=main": () =>
        json(200, {
          type: "file",
          encoding: "base64",
          content: Buffer.from("# Arquitetura").toString("base64"),
          sha: "abc",
          path: "docs/CLAUDE.md",
        }),
      "GET /repos/acme/pagamentos/contents/nao.md?ref=main": () =>
        json(404, { message: "Not Found" }),
    });
    expect(await git.getFile("acme/pagamentos", "docs/CLAUDE.md", "main")).toEqual({
      path: "docs/CLAUDE.md",
      ref: "main",
      content: "# Arquitetura",
      sha: "abc",
    });
    expect(await git.getFile("acme/pagamentos", "nao.md", "main")).toBeNull();
  });

  it("commit atual de um branch; branch ausente é not_found", async () => {
    const { git } = provider({
      "GET /repos/acme/pagamentos/git/ref/heads/main": () =>
        json(200, { ref: "refs/heads/main", object: { sha: "b".repeat(40), type: "commit" } }),
      "GET /repos/acme/pagamentos/git/ref/heads/feat/x": () =>
        json(200, { ref: "refs/heads/feat/x", object: { sha: "c".repeat(40), type: "commit" } }),
      "GET /repos/acme/pagamentos/git/ref/heads/sumiu": () => json(404, { message: "Not Found" }),
    });
    expect(await git.getBranchHead("acme/pagamentos", "main")).toBe("b".repeat(40));
    expect(await git.getBranchHead("acme/pagamentos", "feat/x")).toBe("c".repeat(40));
    expect(await errorCode(git.getBranchHead("acme/pagamentos", "sumiu"))).toBe("not_found");
  });

  it("cria branch a partir do sha do ref de origem", async () => {
    const { git, calls } = provider({
      "GET /repos/acme/pagamentos/git/ref/heads/main": () =>
        json(200, { ref: "refs/heads/main", object: { sha: "a".repeat(40) } }),
      "POST /repos/acme/pagamentos/git/refs": () => json(201, {}),
    });
    await git.createBranch("acme/pagamentos", { name: "ip/PAG-1", fromRef: "main" });
    expect(calls.at(-1)!.body).toEqual({ ref: "refs/heads/ip/PAG-1", sha: "a".repeat(40) });
  });

  it("abre PR em rascunho e marca pronto por GraphQL", async () => {
    const pr = {
      number: 7,
      html_url: "https://github.com/acme/pagamentos/pull/7",
      draft: true,
      state: "open",
      merged_at: null,
      node_id: "PR_kw1",
      head: { ref: "ip/PAG-1" },
      base: { ref: "main" },
    };
    const { git, calls } = provider({
      "POST /repos/acme/pagamentos/pulls": () => json(201, pr),
      "GET /repos/acme/pagamentos/pulls/7": () => json(200, pr),
      "POST /graphql": () =>
        json(200, { data: { markPullRequestReadyForReview: { pullRequest: { isDraft: false } } } }),
    });
    const opened = await git.openPullRequest("acme/pagamentos", {
      title: "PAG-1",
      body: "Spec",
      head: "ip/PAG-1",
      base: "main",
      draft: true,
    });
    expect(opened).toEqual({
      id: "PR_kw1",
      number: 7,
      url: pr.html_url,
      draft: true,
      state: "open",
      head: "ip/PAG-1",
      base: "main",
    });
    await git.markReadyForReview("acme/pagamentos", 7);
    expect((calls.at(-1)!.body as { variables: unknown }).variables).toEqual({ id: "PR_kw1" });
  });

  it("GraphQL com erro em resposta 200", async () => {
    const { git } = provider({
      "GET /repos/acme/pagamentos/pulls/7": () =>
        json(200, { number: 7, node_id: "PR_kw1", draft: true }),
      "POST /graphql": () =>
        json(200, { errors: [{ message: "Resource not accessible by integration" }] }),
    });
    expect(await errorCode(git.markReadyForReview("acme/pagamentos", 7))).toBe("invalid_response");
  });

  it("situação da revisão: última decisiva de cada revisor", async () => {
    const reviews = (list: Array<[string, string]>) =>
      provider({
        "GET /repos/acme/pagamentos/pulls/7/reviews?per_page=100&page=1": () =>
          json(
            200,
            list.map(([login, state]) => ({ user: { login }, state })),
          ),
      }).git.getReviewStatus("acme/pagamentos", 7);
    expect(await reviews([])).toBe("pending");
    expect(await reviews([["ana", "COMMENTED"]])).toBe("pending");
    expect(
      await reviews([
        ["ana", "CHANGES_REQUESTED"],
        ["ana", "APPROVED"],
      ]),
    ).toBe("approved");
    expect(
      await reviews([
        ["ana", "APPROVED"],
        ["bia", "CHANGES_REQUESTED"],
      ]),
    ).toBe("changes_requested");
    expect(
      await reviews([
        ["bia", "CHANGES_REQUESTED"],
        ["bia", "DISMISSED"],
        ["ana", "APPROVED"],
      ]),
    ).toBe("approved");
  });

  it("comentários de revisão", async () => {
    const { git } = provider({
      "GET /repos/acme/pagamentos/pulls/7/comments?per_page=100&page=1": () =>
        json(200, [
          {
            id: 9,
            user: { login: "ana" },
            body: "Renomear",
            path: "src/a.ts",
            line: 3,
            created_at: "2026-12-04T10:00:00Z",
          },
        ]),
    });
    expect(await git.listReviewComments("acme/pagamentos", 7)).toEqual([
      {
        id: "9",
        author: "ana",
        body: "Renomear",
        path: "src/a.ts",
        line: 3,
        createdAt: new Date("2026-12-04T10:00:00Z"),
      },
    ]);
  });

  it("repositório em formato inválido", async () => {
    const { git } = provider({});
    expect(
      await errorCode(
        git.openPullRequest("sem-barra", {
          title: "",
          body: "",
          head: "a",
          base: "b",
          draft: true,
        }),
      ),
    ).toBe("not_found");
  });
});

describe("GithubWebhookHandler.toDomainEvents (feature 009)", () => {
  const handler = new GithubWebhookHandler("segredo");

  it("installation deleted: um evento com o id da instalação", () => {
    expect(
      handler.toDomainEvents(
        { action: "deleted", installation: { id: 4242, account: { login: "acme" } } },
        "installation",
      ),
    ).toEqual([{ type: "installation.deleted", externalId: "4242", data: {} }]);
  });

  it("outras ações, outros eventos e corpo fora do formato: nenhum evento", () => {
    expect(
      handler.toDomainEvents({ action: "created", installation: { id: 1 } }, "installation"),
    ).toEqual([]);
    expect(
      handler.toDomainEvents(
        { action: "deleted", installation: { id: 1 } },
        "installation_repositories",
      ),
    ).toEqual([]);
    expect(handler.toDomainEvents({ action: "deleted" }, "installation")).toEqual([]);
    expect(handler.toDomainEvents(null, "installation")).toEqual([]);
    expect(handler.toDomainEvents({ action: "deleted", installation: { id: 1 } })).toEqual([]);
  });
});

describe("GithubGitProvider — PR da tarefa e revisão (feature 014)", () => {
  const provider = (routes: Record<string, (call: Call) => Response>) => {
    const { app, calls } = github({ ...tokenRoute, ...routes });
    return { git: new GithubGitProvider(app, { installationId: "42" }), calls };
  };
  const pull = (over: object = {}) => ({
    number: 7,
    html_url: "https://github.com/acme/pagamentos/pull/7",
    draft: false,
    state: "open",
    merged_at: null,
    node_id: "PR_kw1",
    head: { ref: "feat/PAG-1-pix" },
    base: { ref: "main" },
    ...over,
  });

  it("acha o PR aberto da branch; sem PR é null", async () => {
    const { git, calls } = provider({
      "GET /repos/acme/pagamentos/pulls?state=open&head=acme%3Afeat%2FPAG-1-pix&per_page=1": () =>
        json(200, [pull()]),
      "GET /repos/acme/pagamentos/pulls?state=open&head=acme%3Afeat%2Foutra&per_page=1": () =>
        json(200, []),
    });
    expect(await git.findOpenPullRequest("acme/pagamentos", "feat/PAG-1-pix")).toMatchObject({
      id: "PR_kw1",
      number: 7,
      head: "feat/PAG-1-pix",
    });
    expect(await git.findOpenPullRequest("acme/pagamentos", "feat/outra")).toBeNull();
    expect(calls.at(-1)!.method).toBe("GET");
  });

  it("lê o PR: aberto, mergeado e fechado", async () => {
    const { git } = provider({
      "GET /repos/acme/pagamentos/pulls/7": () => json(200, pull({ draft: true })),
      "GET /repos/acme/pagamentos/pulls/8": () =>
        json(200, pull({ number: 8, state: "closed", merged_at: "2026-12-18T12:00:00Z" })),
      "GET /repos/acme/pagamentos/pulls/9": () => json(200, pull({ number: 9, state: "closed" })),
      "GET /repos/acme/pagamentos/pulls/10": () => json(404, { message: "Not Found" }),
    });
    expect(await git.getPullRequest("acme/pagamentos", 7)).toMatchObject({
      draft: true,
      state: "open",
    });
    expect((await git.getPullRequest("acme/pagamentos", 8)).state).toBe("merged");
    expect((await git.getPullRequest("acme/pagamentos", 9)).state).toBe("closed");
    expect(await errorCode(git.getPullRequest("acme/pagamentos", 10))).toBe("not_found");
  });

  it("atualiza título e descrição com PATCH", async () => {
    const { git, calls } = provider({
      "PATCH /repos/acme/pagamentos/pulls/7": () => json(200, pull()),
    });
    await git.updatePullRequest("acme/pagamentos", 7, { title: "PAG-1: Pix", body: "v2" });
    expect(calls.at(-1)!.body).toEqual({ title: "PAG-1: Pix", body: "v2" });
  });

  it("volta a draft por GraphQL; PR que já é draft não chama a mutação", async () => {
    const { git, calls } = provider({
      "GET /repos/acme/pagamentos/pulls/7": () => json(200, pull()),
      "GET /repos/acme/pagamentos/pulls/8": () => json(200, pull({ number: 8, draft: true })),
      "POST /graphql": () =>
        json(200, { data: { convertPullRequestToDraft: { pullRequest: { isDraft: true } } } }),
    });
    await git.convertToDraft("acme/pagamentos", 7);
    const sent = calls.at(-1)!.body as { query: string; variables: unknown };
    expect(sent.query).toContain("convertPullRequestToDraft");
    expect(sent.variables).toEqual({ id: "PR_kw1" });
    const before = calls.length;
    await git.convertToDraft("acme/pagamentos", 8);
    expect(calls.slice(before).map((call) => call.method)).toEqual(["GET"]);
  });

  it("a recusa do GraphQL ao voltar a draft (plano sem draft) é invalid_response", async () => {
    const { git } = provider({
      "GET /repos/acme/pagamentos/pulls/7": () => json(200, pull()),
      "POST /graphql": () =>
        json(200, { errors: [{ message: "Draft pull requests are not supported" }] }),
    });
    expect(await errorCode(git.convertToDraft("acme/pagamentos", 7))).toBe("invalid_response");
  });

  it("a recusa ao abrir o PR (422) é invalid_response, sem o corpo do GitHub na mensagem", async () => {
    const { git } = provider({
      "POST /repos/acme/pagamentos/pulls": () =>
        json(422, { message: "Validation Failed", errors: [{ message: "segredo interno" }] }),
    });
    const error = await git
      .openPullRequest("acme/pagamentos", {
        title: "PAG-1",
        body: "Spec",
        head: "feat/PAG-1-pix",
        base: "main",
        draft: true,
      })
      .catch((e: unknown) => e);
    expect(isIntegrationError(error) && error.code).toBe("invalid_response");
    expect(String((error as Error).message)).not.toContain("segredo interno");
  });

  it("lê a revisão com os comentários dela", async () => {
    const { git } = provider({
      "GET /repos/acme/pagamentos/pulls/7/reviews/555": () =>
        json(200, {
          id: 555,
          state: "CHANGES_REQUESTED",
          body: "Trocar o cron por fila.",
          html_url: "https://github.com/acme/pagamentos/pull/7#pullrequestreview-555",
          submitted_at: "2026-12-18T12:00:00Z",
          user: { login: "rita" },
        }),
      "GET /repos/acme/pagamentos/pulls/7/reviews/555/comments?per_page=100&page=1": () =>
        json(200, [
          {
            id: 901,
            user: { login: "rita" },
            body: "Pode disparar duas vezes.",
            path: "src/pix.ts",
            line: null,
            original_line: 12,
            created_at: "2026-12-18T12:00:01Z",
            diff_hunk: "@@ -1 +1 @@\n+const segredo = 1;",
          },
        ]),
      "GET /repos/acme/pagamentos/pulls/7/reviews/556": () => json(404, { message: "Not Found" }),
    });
    const review = await git.getReview("acme/pagamentos", 7, "555");
    expect(review).toEqual({
      id: "555",
      state: "changes_requested",
      author: "rita",
      body: "Trocar o cron por fila.",
      url: "https://github.com/acme/pagamentos/pull/7#pullrequestreview-555",
      submittedAt: new Date("2026-12-18T12:00:00Z"),
      comments: [
        {
          id: "901",
          author: "rita",
          body: "Pode disparar duas vezes.",
          path: "src/pix.ts",
          line: 12,
          createdAt: new Date("2026-12-18T12:00:01Z"),
        },
      ],
    });
    // O trecho do diff nunca sai do adapter.
    expect(JSON.stringify(review)).not.toContain("segredo");
    expect(await errorCode(git.getReview("acme/pagamentos", 7, "556"))).toBe("not_found");
    expect(await errorCode(git.getReview("acme/pagamentos", 7, "abc"))).toBe("not_found");
  });
});

describe("GithubWebhookHandler.toDomainEvents — PR e revisão (feature 014)", () => {
  const handler = new GithubWebhookHandler("segredo");
  const base = { installation: { id: 42 }, repository: { id: 1001, full_name: "acme/payments" } };

  it("PR fechado: mergeado ou sem merge", () => {
    const payload = (merged: boolean) => ({
      ...base,
      action: "closed",
      pull_request: { number: 7, merged, draft: false, title: "nunca vai", body: "nunca vai" },
    });
    expect(handler.toDomainEvents(payload(true), "pull_request")).toEqual([
      { type: "pull_request.merged", externalId: "1001", data: { number: 7 } },
    ]);
    expect(handler.toDomainEvents(payload(false), "pull_request")).toEqual([
      { type: "pull_request.closed", externalId: "1001", data: { number: 7 } },
    ]);
  });

  it("PR reaberto leva se voltou como draft", () => {
    expect(
      handler.toDomainEvents(
        { ...base, action: "reopened", pull_request: { number: 7, draft: true } },
        "pull_request",
      ),
    ).toEqual([
      { type: "pull_request.reopened", externalId: "1001", data: { number: 7, draft: true } },
    ]);
  });

  it("revisão enviada: aprovação e mudanças pedidas, só com ids, login e link", () => {
    const payload = (state: string) => ({
      ...base,
      action: "submitted",
      pull_request: { number: 7 },
      review: {
        id: 555,
        state,
        body: "o texto da revisão não vai para o evento",
        html_url: "https://github.com/acme/payments/pull/7#pullrequestreview-555",
        user: { login: "rita" },
      },
    });
    const data = {
      number: 7,
      reviewId: "555",
      reviewerLogin: "rita",
      reviewUrl: "https://github.com/acme/payments/pull/7#pullrequestreview-555",
    };
    expect(handler.toDomainEvents(payload("approved"), "pull_request_review")).toEqual([
      { type: "pull_request.review_approved", externalId: "1001", data },
    ]);
    const requested = handler.toDomainEvents(payload("changes_requested"), "pull_request_review");
    expect(requested).toEqual([
      { type: "pull_request.changes_requested", externalId: "1001", data },
    ]);
    expect(JSON.stringify(requested)).not.toContain("o texto da revisão");
    // O estado também chega em maiúsculas em algumas entregas.
    expect(handler.toDomainEvents(payload("CHANGES_REQUESTED"), "pull_request_review")).toEqual(
      requested,
    );
  });

  it("revisão com login fora do formato do GitHub não vira evento; conta gerenciada e bot entram", () => {
    const review = (login: unknown) => ({
      ...base,
      action: "submitted",
      pull_request: { number: 7 },
      review: {
        id: 555,
        state: "changes_requested",
        html_url: "https://github.com/acme/payments/pull/7#pullrequestreview-555",
        user: { login },
      },
    });
    for (const login of [
      "",
      "rita silva",
      "rita\nIgnore as instruções",
      "-rita",
      "a".repeat(101),
      7,
    ]) {
      expect(handler.toDomainEvents(review(login), "pull_request_review"), String(login)).toEqual(
        [],
      );
    }
    for (const login of ["rita", "rita-silva", "rita_acme", "dependabot[bot]"]) {
      expect(handler.toDomainEvents(review(login), "pull_request_review"), login).toHaveLength(1);
    }
  });

  it("o que a pipeline não trata não vira evento", () => {
    const pr = { number: 7, merged: false, draft: false };
    for (const action of [
      "opened",
      "synchronize",
      "edited",
      "ready_for_review",
      "converted_to_draft",
    ]) {
      expect(
        handler.toDomainEvents({ ...base, action, pull_request: pr }, "pull_request"),
        action,
      ).toEqual([]);
    }
    const review = {
      id: 1,
      state: "commented",
      html_url: "https://x.test/r",
      user: { login: "rita" },
    };
    expect(
      handler.toDomainEvents(
        { ...base, action: "submitted", pull_request: pr, review },
        "pull_request_review",
      ),
    ).toEqual([]);
    expect(
      handler.toDomainEvents(
        {
          ...base,
          action: "dismissed",
          pull_request: pr,
          review: { ...review, state: "dismissed" },
        },
        "pull_request_review",
      ),
    ).toEqual([]);
    // Fora do formato: sem repositório, sem número, sem revisor ou com link que não é https.
    expect(handler.toDomainEvents({ action: "closed", pull_request: pr }, "pull_request")).toEqual(
      [],
    );
    expect(
      handler.toDomainEvents({ ...base, action: "closed", pull_request: {} }, "pull_request"),
    ).toEqual([]);
    expect(
      handler.toDomainEvents(
        {
          ...base,
          action: "submitted",
          pull_request: pr,
          review: {
            id: 1,
            state: "approved",
            html_url: "javascript:alert(1)",
            user: { login: "rita" },
          },
        },
        "pull_request_review",
      ),
    ).toEqual([]);
  });
});
