// Remote do Git (`git remote get-url origin`) → host e `dono/repo` (feature 007, GET /repositories/resolve).

export interface ParsedRemote {
  /** Em minúsculas (ex. `github.com`). */
  host: string;
  /** `dono/repo`, com a grafia do remote. */
  fullName: string;
}

const SEGMENT = /^[A-Za-z0-9._-]+$/;
const URL_SCHEMES = new Set(["http:", "https:", "ssh:", "git:"]);
/** `git@host:dono/repo` (forma scp): usuário opcional, host, dois-pontos e caminho que não começa com `//`. */
const SCP_LIKE = /^(?:[^@\s/:]+@)?([^@\s/:]+):(?!\/\/)(\S+)$/;

function fullNameOf(path: string): string | null {
  const segments = path
    .replace(/^\/+/, "")
    .replace(/\/+$/, "")
    .replace(/\.git$/i, "")
    .split("/");
  if (segments.length !== 2) return null;
  for (const segment of segments) {
    if (!SEGMENT.test(segment) || segment === "." || segment === "..") return null;
  }
  return segments.join("/");
}

/**
 * Aceita `https://host/dono/repo`, `ssh://git@host/dono/repo` e `git@host:dono/repo`, com ou sem `.git` e
 * barra final. Credencial embutida na URL é descartada. Devolve nulo para o que não é remote de repositório
 * (caminho local, URL sem `dono/repo`).
 */
export function parseRemoteUrl(remote: string): ParsedRemote | null {
  const value = remote.trim();
  if (!value) return null;

  if (value.includes("://")) {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      return null;
    }
    if (!URL_SCHEMES.has(url.protocol) || !url.hostname) return null;
    let path: string;
    try {
      path = decodeURIComponent(url.pathname);
    } catch {
      return null;
    }
    const fullName = fullNameOf(path);
    return fullName ? { host: url.hostname.toLowerCase(), fullName } : null;
  }

  const scp = SCP_LIKE.exec(value);
  if (!scp) return null;
  const fullName = fullNameOf(scp[2]!);
  return fullName ? { host: scp[1]!.toLowerCase(), fullName } : null;
}
