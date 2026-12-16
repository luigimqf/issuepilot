import type {
  GitAuthProvider,
  IssueTrackerAuthProvider,
} from "./auth/integration-auth-provider.js";
import type { UserAccountLinker } from "./auth/user-account-linker.js";
import { FakeIntegrations } from "./fake/fake-integrations.js";
import type { GitProviderFactory } from "./git/git-provider.js";
import { GithubApp } from "./github/github-app.js";
import { GithubAuthProvider } from "./github/github-auth.js";
import { GithubGitProviderFactory } from "./github/github-git-provider.js";
import { GithubWebhookHandler } from "./github/github-webhook-handler.js";
import type { IssueTrackerProviderFactory } from "./issue-tracker/issue-tracker-provider.js";
import { JiraAccountLinker } from "./jira/jira-account-linker.js";
import { JiraAuthProvider } from "./jira/jira-auth.js";
import { JiraIssueTrackerFactory } from "./jira/jira-issue-tracker.js";
import { JiraWebhookHandler } from "./jira/jira-webhook-handler.js";
import type { WebhookHandler } from "./webhooks/webhook-handler.js";

/** Tudo o que a API e o worker usam dos fornecedores de integração. */
export interface IntegrationProviders {
  issueTrackerAuth: IssueTrackerAuthProvider;
  /** Vínculo da conta do próprio usuário, por fornecedor (feature 016). */
  accountLinkers: { jira: UserAccountLinker };
  gitAuth: GitAuthProvider;
  issueTracker: IssueTrackerProviderFactory;
  git: GitProviderFactory;
  jiraWebhooks: WebhookHandler;
  githubWebhooks: WebhookHandler;
  /** Presente só com `INTEGRATIONS_PROVIDER=fake`, para os testes prepararem e conferirem o estado. */
  fake?: FakeIntegrations;
}

export type IntegrationsEnv = Partial<
  Record<
    | "INTEGRATIONS_PROVIDER"
    | "INTEGRATIONS_FAKE_REMOTE_INSTALLATIONS"
    | "INTEGRATIONS_FAKE_DIR"
    | "NODE_ENV"
    | "API_URL"
    | "JIRA_OAUTH_CLIENT_ID"
    | "JIRA_OAUTH_CLIENT_SECRET"
    | "JIRA_OAUTH_REDIRECT_URI"
    | "GITHUB_APP_ID"
    | "GITHUB_APP_SLUG"
    | "GITHUB_APP_PRIVATE_KEY"
    | "GITHUB_APP_CLIENT_ID"
    | "GITHUB_APP_CLIENT_SECRET"
    | "GITHUB_APP_WEBHOOK_SECRET",
    string
  >
>;

/** Segredos usados pelos handlers de webhook reais quando os testes rodam com o fake. */
export const FAKE_WEBHOOK_SECRETS = {
  jira: "test-jira-client-secret",
  github: "test-github-webhook-secret",
} as const;

/** Client id do app do Jira no fake: o `iss` que o handler de webhook exige nos testes. */
export const FAKE_JIRA_CLIENT_ID = "test-jira-client-id";

/** Callback do GitHub App (`Callback URL` configurada no app). */
export function githubCallbackUrl(apiUrl: string): string {
  return `${apiUrl.replace(/\/+$/, "")}/integrations/github/oauth/callback`;
}

/** Cria o valor no primeiro acesso: falta de configuração de um fornecedor só falha quando ele é usado. */
function lazy<T extends object>(build: { [K in keyof T]: () => T[K] }): T {
  const target = {} as T;
  for (const key of Object.keys(build) as Array<keyof T>) {
    let value: T[typeof key] | undefined;
    Object.defineProperty(target, key, {
      enumerable: true,
      get: () => (value ??= build[key]()),
    });
  }
  return target;
}

/**
 * Escolhe os adapters por `INTEGRATIONS_PROVIDER` (real | fake). O fake só é aceito com NODE_ENV=test;
 * em qualquer outro ambiente a API e o worker não sobem. Os adapters reais nascem no primeiro uso: sem as
 * variáveis do GitHub, por exemplo, a API sobe e só a conexão com o GitHub falha (com o nome da variável).
 */
export function createIntegrationProviders(
  env: IntegrationsEnv = process.env,
): IntegrationProviders {
  const kind = env.INTEGRATIONS_PROVIDER || "real";
  if (env.INTEGRATIONS_FAKE_DIR && kind !== "fake") {
    throw new Error("INTEGRATIONS_FAKE_DIR só vale com INTEGRATIONS_PROVIDER=fake.");
  }
  if (kind === "fake") {
    if (env.NODE_ENV !== "test")
      throw new Error("INTEGRATIONS_PROVIDER=fake só é permitido com NODE_ENV=test.");
    const apiUrl = (env.API_URL || "http://localhost:3000/api").replace(/\/+$/, "");
    const fake = new FakeIntegrations({
      jiraRedirectUri: env.JIRA_OAUTH_REDIRECT_URI || `${apiUrl}/integrations/jira/oauth/callback`,
      githubRedirectUri: githubCallbackUrl(apiUrl),
      remoteInstallations: env.INTEGRATIONS_FAKE_REMOTE_INSTALLATIONS === "on",
      sharedDir: env.INTEGRATIONS_FAKE_DIR || undefined,
    });
    return {
      issueTrackerAuth: fake.issueTrackerAuth,
      accountLinkers: fake.accountLinkers,
      gitAuth: fake.gitAuth,
      issueTracker: fake.issueTracker,
      git: fake.git,
      // A verificação de webhook não faz rede: os testes usam os handlers reais com segredos de teste.
      jiraWebhooks: new JiraWebhookHandler({
        clientId: FAKE_JIRA_CLIENT_ID,
        clientSecret: FAKE_WEBHOOK_SECRETS.jira,
      }),
      githubWebhooks: new GithubWebhookHandler(FAKE_WEBHOOK_SECRETS.github),
      fake,
    };
  }
  if (kind === "real") {
    let app: GithubApp | undefined;
    const githubApp = () =>
      (app ??= new GithubApp({
        appId: env.GITHUB_APP_ID ?? "",
        privateKey: env.GITHUB_APP_PRIVATE_KEY ?? "",
      }));
    return lazy<IntegrationProviders>({
      issueTrackerAuth: () =>
        new JiraAuthProvider({
          clientId: env.JIRA_OAUTH_CLIENT_ID ?? "",
          clientSecret: env.JIRA_OAUTH_CLIENT_SECRET ?? "",
          redirectUri: env.JIRA_OAUTH_REDIRECT_URI ?? "",
        }),
      accountLinkers: () =>
        lazy<IntegrationProviders["accountLinkers"]>({
          jira: () =>
            new JiraAccountLinker({
              clientId: env.JIRA_OAUTH_CLIENT_ID ?? "",
              clientSecret: env.JIRA_OAUTH_CLIENT_SECRET ?? "",
              redirectUri: env.JIRA_OAUTH_REDIRECT_URI ?? "",
            }),
        }),
      gitAuth: () =>
        new GithubAuthProvider(githubApp(), {
          slug: env.GITHUB_APP_SLUG ?? "",
          clientId: env.GITHUB_APP_CLIENT_ID ?? "",
          clientSecret: env.GITHUB_APP_CLIENT_SECRET ?? "",
        }),
      issueTracker: () => new JiraIssueTrackerFactory(),
      git: () => new GithubGitProviderFactory(githubApp()),
      jiraWebhooks: () =>
        new JiraWebhookHandler({
          clientId: env.JIRA_OAUTH_CLIENT_ID ?? "",
          clientSecret: env.JIRA_OAUTH_CLIENT_SECRET ?? "",
        }),
      githubWebhooks: () => new GithubWebhookHandler(env.GITHUB_APP_WEBHOOK_SECRET ?? ""),
      fake: () => undefined,
    });
  }
  throw new Error(`INTEGRATIONS_PROVIDER desconhecido: ${kind} (use real ou fake).`);
}
