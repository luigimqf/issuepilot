// Atlassian Document Format (descrições e comentários do Jira REST v3) ↔ texto.
// Leitura: títulos viram linhas Markdown (`## Título`), para a validação do template por seções.
// Escrita: parágrafos separados por linha em branco; quebras simples viram `hardBreak`.

export interface AdfNode {
  type: string;
  text?: string;
  attrs?: Record<string, unknown>;
  content?: AdfNode[];
}

export interface AdfDoc {
  type: "doc";
  version: 1;
  content: AdfNode[];
}

const inline = (nodes: AdfNode[] = []): string =>
  nodes
    .map((node) => {
      if (node.type === "text") return node.text ?? "";
      if (node.type === "hardBreak") return "\n";
      if (node.type === "mention") return String(node.attrs?.text ?? "");
      if (node.type === "emoji") return String(node.attrs?.text ?? node.attrs?.shortName ?? "");
      if (node.type === "inlineCard") return String(node.attrs?.url ?? "");
      return inline(node.content);
    })
    .join("");

function block(node: AdfNode, prefix = ""): string[] {
  switch (node.type) {
    case "heading": {
      const level = Math.min(Math.max(Number(node.attrs?.level ?? 1), 1), 6);
      return [`${"#".repeat(level)} ${inline(node.content)}`];
    }
    case "paragraph":
      return inline(node.content)
        .split("\n")
        .map((line) => prefix + line);
    case "bulletList":
    case "orderedList":
      return (node.content ?? []).flatMap((item, index) => {
        const marker = node.type === "bulletList" ? "- " : `${index + 1}. `;
        const lines = (item.content ?? []).flatMap((child) => block(child));
        return lines.map((line, i) => prefix + (i === 0 ? marker : "  ") + line);
      });
    case "codeBlock":
      return ["```", ...inline(node.content).split("\n"), "```"];
    case "blockquote":
      return (node.content ?? []).flatMap((child) => block(child, `${prefix}> `));
    case "rule":
      return ["---"];
    default:
      return node.content ? node.content.flatMap((child) => block(child, prefix)) : [];
  }
}

export function adfToText(doc: unknown): string {
  if (typeof doc === "string") return doc;
  if (!doc || typeof doc !== "object" || !Array.isArray((doc as AdfNode).content)) return "";
  return ((doc as AdfNode).content ?? [])
    .map((node) => block(node).join("\n"))
    .filter((text) => text !== "")
    .join("\n\n");
}

export function textToAdf(text: string): AdfDoc {
  const paragraphs = text
    .split(/\r?\n\s*\r?\n/)
    .map((p) => p.replace(/^\r?\n+|\r?\n+$/g, ""))
    .filter((p) => p.trim() !== "");
  return {
    type: "doc",
    version: 1,
    content: paragraphs.map((paragraph) => ({
      type: "paragraph",
      content: paragraph.split(/\r?\n/).flatMap((line, i): AdfNode[] => {
        const nodes: AdfNode[] = i > 0 ? [{ type: "hardBreak" }] : [];
        return line ? [...nodes, { type: "text", text: line }] : nodes;
      }),
    })),
  };
}
