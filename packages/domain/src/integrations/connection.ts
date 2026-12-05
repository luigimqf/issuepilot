// Regras da conexão com fornecedores, sem conhecer nenhum: escopos e estado da integração.

export type IntegrationStatus = "connected" | "error" | "disconnected";

/** Escopos/permissões exigidos que o fornecedor não concedeu, na ordem dos exigidos. */
export function missingScopes(required: readonly string[], granted: readonly string[]): string[] {
  const grantedSet = new Set(granted);
  return required.filter((scope) => !grantedSet.has(scope));
}

/** Status da integração logo depois de conectar: com escopo faltando, já nasce "Com erro". */
export function statusAfterConnect(missing: readonly string[]): IntegrationStatus {
  return missing.length === 0 ? "connected" : "error";
}

/**
 * Site do issue tracker a conectar, entre os que a conta autorizou (a Atlassian devolve todos os sites que a
 * pessoa já autorizou para o app, não só o escolhido agora). Na reconexão vale o site já conectado no tenant;
 * com um só site, ele; com mais de um e nenhum já conectado, é ambíguo e nada deve ser gravado.
 */
export function chooseIssueTrackerSite(
  authorizedSiteIds: readonly string[],
  connectedSiteId: string | null,
): { siteId: string } | { ambiguous: true } | { none: true } {
  if (connectedSiteId && authorizedSiteIds.includes(connectedSiteId))
    return { siteId: connectedSiteId };
  if (authorizedSiteIds.length === 0) return { none: true };
  if (authorizedSiteIds.length === 1) return { siteId: authorizedSiteIds[0]! };
  return { ambiguous: true };
}
