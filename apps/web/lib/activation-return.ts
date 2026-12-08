import { normalizeUserCode } from "@issue-pilot/domain";

// Volta do login para a tela de ativação do CLI (feature 007). Quem abre o endereço que o
// /issue-pilot:login mostra sem estar logado passa pelo login e precisa voltar com o código. Só o código,
// validado, viaja pelo login: nunca um caminho de retorno livre (redirecionamento aberto).

export const ACTIVATION_PATH = "/cli/ativar";

/** Caminho da tela de ativação para um código com a forma certa; senão nulo. */
export function activationPath(code: string | null | undefined): string | null {
  const normalized = code ? normalizeUserCode(code) : null;
  return normalized ? `${ACTIVATION_PATH}?code=${normalized}` : null;
}

/** Código do device flow no endereço pedido, se o endereço é o da tela de ativação. */
export function activationCodeFromUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.pathname !== ACTIVATION_PATH) return null;
  const code = parsed.searchParams.get("code");
  return code ? normalizeUserCode(code) : null;
}
