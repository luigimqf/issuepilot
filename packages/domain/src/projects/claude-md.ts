// Arquivo de referência do projeto (`CLAUDE.md`) na raiz do repositório: seções obrigatórias detectadas por
// títulos `##` fixos do template do plugin, sem diferenciar maiúsculas; basta o título existir (D11; spec 003).
// Recebe só o texto: quem lê o arquivo é o adapter do Git. O conteúdo é dado, nunca vai a log nem a modelo.

export const CLAUDE_MD_REQUIRED_SECTIONS = [
  "Arquitetura e pastas",
  "Padrões de código e nomenclatura",
  "Bibliotecas aprovadas e proibidas",
  "Como rodar testes, lint e build",
  "Convenções de branch, commit e PR",
  "Exemplos de referência",
] as const;

/** Resultado da checagem; `unknown` só existe antes da primeira leitura (padrão do banco). */
export type ClaudeMdStatus = "unknown" | "missing" | "invalid" | "valid";

export interface ClaudeMdCheckResult {
  status: ClaudeMdStatus;
  /** Seções faltando, na ordem do template; vazio quando `missing` ou `valid`. */
  missingSections: string[];
}

const FENCE = /^\s{0,3}(`{3,}|~{3,})/;
const LEVEL_2_HEADING = /^\s{0,3}##[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/;

const normalize = (title: string) => title.trim().replace(/\s+/g, " ").toLowerCase();

/** `null` = arquivo ausente na raiz do branch padrão. */
export function checkClaudeMd(content: string | null): ClaudeMdCheckResult {
  if (content === null) return { status: "missing", missingSections: [] };
  const titles = new Set<string>();
  let fence: string | null = null;
  for (const line of content.split(/\r?\n/)) {
    const marker = FENCE.exec(line)?.[1];
    if (marker) {
      if (fence === null) fence = marker[0]!;
      else if (marker[0] === fence) fence = null;
      continue;
    }
    if (fence !== null) continue;
    const heading = LEVEL_2_HEADING.exec(line);
    if (heading) titles.add(normalize(heading[1]!));
  }
  const missingSections = CLAUDE_MD_REQUIRED_SECTIONS.filter(
    (section) => !titles.has(normalize(section)),
  );
  return { status: missingSections.length === 0 ? "valid" : "invalid", missingSections };
}

/** "CLAUDE.md incompleto: faltam {seções}": separadas por vírgula, porque os nomes contêm " e ". */
export function formatMissingSections(sections: readonly string[]): string {
  return sections.join(", ");
}

/** A checagem nova difere da gravada (status ou seções faltando)? Só então vale um evento. */
export function claudeMdCheckChanged(
  before: { status: ClaudeMdStatus; missingSections: readonly string[] },
  after: { status: ClaudeMdStatus; missingSections: readonly string[] },
): boolean {
  return (
    before.status !== after.status ||
    before.missingSections.length !== after.missingSections.length ||
    before.missingSections.some((section, i) => section !== after.missingSections[i])
  );
}
