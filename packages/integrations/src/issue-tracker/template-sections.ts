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

/**
 * Seções obrigatórias ausentes num texto com títulos Markdown (`# Título`, `## Título`): a seção conta se o
 * título existe (sem diferenciar maiúsculas nem acentos; feature 010) e há conteúdo até o próximo título.
 * Comentários não são conteúdo.
 */
export function missingMarkdownSections(description: string, requiredSections: string[]): string[] {
  const filled = new Set<string>();
  let current: string | null = null;
  for (const line of stripComments(description).split(/\r?\n/)) {
    const heading = /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) {
      current = comparable(heading[1]!);
    } else if (current && line.trim() !== "") {
      filled.add(current);
    }
  }
  return requiredSections.filter((section) => !filled.has(comparable(section)));
}
