// "Copiar modelo" (RF-008; spec 004): texto da descrição da tarefa com uma seção `## <rótulo>` por campo.
// A ajuda e o exemplo vão como comentário `<!-- ... -->`, que a leitura das seções ignora
// (`missingMarkdownSections`, em packages/integrations): o modelo colado sem preencher conta como vazio.
import type { TemplateField } from "./template.js";

/** Um `-->` no texto fecharia o comentário antes da hora. */
const insideComment = (text: string) => text.trim().replaceAll("-->", "-- >");

export function renderIssueTemplateModel(fields: readonly TemplateField[]): string {
  const sections = fields.map((field) => {
    const lines = [`## ${field.label}`];
    if (field.help?.trim()) lines.push(`<!-- ${insideComment(field.help)} -->`);
    if (field.example?.trim()) lines.push(`<!-- Exemplo: ${insideComment(field.example)} -->`);
    return lines.join("\n");
  });
  return sections.length === 0 ? "" : `${sections.join("\n\n")}\n`;
}
