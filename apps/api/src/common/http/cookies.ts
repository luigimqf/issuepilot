// Leitura de um cookie do header `Cookie`. A API não usa cookie de sessão (o console manda Bearer); o único
// cookie lido é o `ip_oauth_binding` do callback OAuth, então um parser mínimo basta (sem cookie-parser).

/** Valor do primeiro cookie com o nome dado; `undefined` se ausente. O valor não é decodificado. */
export function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator === -1) continue;
    if (part.slice(0, separator).trim() === name) return part.slice(separator + 1).trim();
  }
  return undefined;
}
