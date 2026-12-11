// Template de tarefa no MVP: seções na descrição com títulos iguais aos rótulos dos campos (RF-008).

/**
 * Tira os comentários `<!-- ... -->` (numa linha ou em várias). O "Copiar modelo" do console põe a ajuda e
 * o exemplo de cada campo em comentários (feature 004): eles não contam como conteúdo da seção. Um
 * `<!--` sem fechar vale só até o fim da própria linha, para não esconder o resto da descrição.
 */
/** Título como é comparado: sem espaços nas pontas, maiúsculas nem acentos (igual a `normalizeFieldLabel`). */
const comparable = (title: string) =>
  title
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase();

function stripComments(text: string): string {
  return text.replace(/<!--[\s\S]*?-->/g, "").replace(/<!--.*$/gm, "");
}

const HEADING = /^#{1,6}\s+(.+?)\s*#*\s*$/;

/**
 * Texto de cada seção pedida (feature 011: os campos do contexto da spec). A chave é o rótulo como veio em
 * `labels` (o do template), e o título é comparado do mesmo jeito que na Definition of Ready. Seção ausente
 * ou sem conteúdo (comentários não contam) fica de fora. Cada título, de qualquer nível, começa uma seção.
 */
export function markdownSections(description: string, labels: string[]): Record<string, string> {
  const wanted = new Map(labels.map((label) => [comparable(label), label]));
  const lines = new Map<string, string[]>();
  let current: string | null = null;
  for (const line of stripComments(description).split(/\r?\n/)) {
    const heading = HEADING.exec(line);
    if (heading) {
      current = wanted.get(comparable(heading[1]!)) ?? null;
      if (current && !lines.has(current)) lines.set(current, []);
    } else if (current) {
      lines.get(current)!.push(line);
    }
  }
  const sections: Record<string, string> = {};
  for (const label of labels) {
    const text = (lines.get(label) ?? []).join("\n").trim();
    if (text !== "") sections[label] = text;
  }
  return sections;
}

/**
 * Seções obrigatórias ausentes num texto com títulos Markdown (`# Título`, `## Título`): a seção conta se o
 * título existe (sem diferenciar maiúsculas nem acentos; feature 010) e há conteúdo até o próximo título.
 * Comentários não são conteúdo.
 */
export function missingMarkdownSections(description: string, requiredSections: string[]): string[] {
  const filled = new Set<string>();
  let current: string | null = null;
  for (const line of stripComments(description).split(/\r?\n/)) {
    const heading = HEADING.exec(line);
    if (heading) {
      current = comparable(heading[1]!);
    } else if (current && line.trim() !== "") {
      filled.add(current);
    }
  }
  return requiredSections.filter((section) => !filled.has(comparable(section)));
}
