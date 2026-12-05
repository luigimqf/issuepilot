// Regra de renovação do token do Jira, comum à API e ao worker. O refresh token da Atlassian é rotativo: duas
// renovações simultâneas com o mesmo refresh token derrubariam a conexão. Por isso: lê sem trava; se o token
// estiver para vencer, trava a linha da integração, relê (outra requisição pode ter renovado) e só então
// renova, gravando o novo par na mesma transação da trava.
import type { IssueTrackerAuthProvider, OAuthTokens } from "../auth/integration-auth-provider.js";
import type { CredentialVault, DataKeyStore } from "../crypto/vault.js";
import { IntegrationError } from "../errors.js";

/** Credenciais do Jira guardadas cifradas em `integrations.encrypted_credentials`. */
export interface JiraCredentials {
  accessToken: string;
  refreshToken: string;
  expiresAt: string;
}

export const toJiraCredentials = (tokens: OAuthTokens): JiraCredentials => ({
  accessToken: tokens.accessToken,
  refreshToken: tokens.refreshToken,
  expiresAt: tokens.expiresAt.toISOString(),
});

/** Renova quando faltar menos que isso para expirar. */
export const JIRA_TOKEN_REFRESH_MARGIN_MS = 60_000;

export interface JiraCredentialAccess {
  /** Lê as credenciais atuais, sem trava. */
  read(): Promise<JiraCredentials>;
  /**
   * Abre uma transação com a linha da integração travada (`SELECT ... FOR UPDATE`), entrega as credenciais
   * relidas e uma função para gravar o novo par antes do commit.
   */
  withLock<T>(
    fn: (current: JiraCredentials, save: (tokens: OAuthTokens) => Promise<void>) => Promise<T>,
  ): Promise<T>;
}

export async function freshJiraAccessToken(
  access: JiraCredentialAccess,
  auth: IssueTrackerAuthProvider,
  now: () => Date = () => new Date(),
): Promise<string> {
  const fresh = (c: JiraCredentials) =>
    new Date(c.expiresAt).getTime() - JIRA_TOKEN_REFRESH_MARGIN_MS > now().getTime();
  const current = await access.read();
  if (fresh(current)) return current.accessToken;
  return access.withLock(async (locked, save) => {
    if (fresh(locked)) return locked.accessToken;
    const tokens = await auth.refresh(locked.refreshToken);
    await save(tokens);
    return tokens.accessToken;
  });
}

/** O que a renovação lê e grava da integração. */
export interface StoredIntegrationCredentials {
  status: string;
  encryptedCredentials: Buffer | null;
  grantedScopes: string[];
}

/**
 * Persistência das credenciais, implementada por `integrationsRepo.credentialStore` (packages/db). Fica
 * genérica na transação para este pacote não depender do ORM.
 */
export interface IntegrationCredentialStore<Tx> {
  withTenant<T>(tenantId: string, fn: (tx: Tx) => Promise<T>): Promise<T>;
  find(tx: Tx, integrationId: string): Promise<StoredIntegrationCredentials | null>;
  /** `SELECT ... FOR UPDATE` na linha da integração. */
  lock(tx: Tx, integrationId: string): Promise<StoredIntegrationCredentials | null>;
  saveCredentials(
    tx: Tx,
    integrationId: string,
    values: { encryptedCredentials: Buffer; grantedScopes: string[] },
  ): Promise<void>;
  dataKeys(tx: Tx): DataKeyStore;
}

export interface JiraAccessTokenDeps<Tx> {
  store: IntegrationCredentialStore<Tx>;
  vault: CredentialVault;
  auth: IssueTrackerAuthProvider;
  now?: () => Date;
}

/**
 * Token do Jira válido para a integração (renovado se preciso), o mesmo caminho na API e no worker.
 * Integração desconectada ou sem credenciais → `IntegrationError("revoked")`. A transação com a linha
 * travada fica aberta durante o refresh na Atlassian, que tem o timeout do `HttpClient` (10 s): um Jira
 * lento não prende a conexão do banco por mais que isso.
 */
export function jiraAccessTokenFor<Tx>(
  deps: JiraAccessTokenDeps<Tx>,
  tenantId: string,
  integrationId: string,
): Promise<string> {
  const { store, vault } = deps;
  const open = async (tx: Tx, row: StoredIntegrationCredentials | null) => {
    if (!row?.encryptedCredentials || row.status === "disconnected") {
      throw new IntegrationError("revoked", "Integração sem credenciais.");
    }
    return vault.open<JiraCredentials>(store.dataKeys(tx), tenantId, row.encryptedCredentials);
  };
  return freshJiraAccessToken(
    {
      read: () =>
        store.withTenant(tenantId, async (tx) => open(tx, await store.find(tx, integrationId))),
      withLock: (fn) =>
        store.withTenant(tenantId, async (tx) => {
          const locked = await store.lock(tx, integrationId);
          const current = await open(tx, locked);
          return fn(current, async (tokens) => {
            await store.saveCredentials(tx, integrationId, {
              encryptedCredentials: await vault.seal(
                store.dataKeys(tx),
                tenantId,
                toJiraCredentials(tokens),
              ),
              // A Atlassian pode omitir `scope` no refresh: aí ficam os escopos já gravados.
              grantedScopes: tokens.scopes.length > 0 ? tokens.scopes : locked!.grantedScopes,
            });
          });
        }),
    },
    deps.auth,
    deps.now,
  );
}
