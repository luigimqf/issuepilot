// Template de tarefa no MVP: seções na descrição com títulos iguais aos rótulos dos campos (RF-008).

/**
 * Seções obrigatórias ausentes num texto com títulos Markdown (`# Título`, `## Título`): a seção conta se o
 * título existe (sem diferenciar maiúsculas) e há conteúdo até o próximo título.
 */
export function missingMarkdownSections(description: string, requiredSections: string[]): string[] {
  const filled = new Set<string>();
  let current: string | null = null;
  for (const line of description.split(/\r?\n/)) {
    const heading = /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) {
      current = heading[1]!.toLowerCase();
    } else if (current && line.trim() !== "") {
      filled.add(current);
    }
  }
  return requiredSections.filter((section) => !filled.has(section.trim().toLowerCase()));
}
