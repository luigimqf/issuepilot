// Gera os arquivos de exemplo da base de conhecimento (feature 006). Os arquivos gerados são versionados;
// este script só existe para refazê-los: `node tests/fixtures/knowledge/generate.mjs`.
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

/** PDF mínimo de uma página. `content` é o fluxo de conteúdo da página (latin1). */
function pdf(content) {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${Buffer.byteLength(content, "latin1")} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
  ];
  let out = "%PDF-1.4\n%\xE2\xE3\xCF\xD3\n";
  const offsets = [];
  objects.forEach((body, index) => {
    offsets.push(Buffer.byteLength(out, "latin1"));
    out += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) out += `${String(offset).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

const escape = (line) => line.replace(/([\\()])/g, "\\$1");

/** Fluxo de conteúdo com uma linha de texto por item; linha vazia separa parágrafos. */
function textPage(lines) {
  const body = lines.map((line) => `(${escape(line)}) Tj T*`).join("\n");
  return `BT\n/F1 11 Tf\n14 TL\n56 780 Td\n${body}\nET`;
}

const lgpd = [
  "Política de Proteção de Dados Pessoais (LGPD)",
  "",
  "1. Objetivo",
  "Esta política define como a Acme trata dados pessoais de clientes e colaboradores,",
  "em conformidade com a Lei Geral de Proteção de Dados.",
  "",
  "2. Dados pessoais em logs",
  "É proibido registrar dados pessoais em logs de aplicação. Nenhum sistema pode logar CPF,",
  "e-mail, telefone ou endereço de clientes. Quando for preciso identificar um cliente em um log,",
  "use o identificador interno, nunca o CPF.",
  "",
  "3. Retenção",
  "Dados pessoais são mantidos apenas pelo tempo necessário à finalidade informada ao titular.",
  "Pedidos de exclusão são atendidos em até 15 dias.",
  "",
  "4. Acesso",
  "O acesso a dados pessoais exige autenticação e fica registrado em trilha de auditoria.",
];

writeFileSync(join(here, "politica-lgpd.pdf"), pdf(textPage(lgpd)));

// Versão 2 da política (feature 012): acrescenta a proibição de enviar CPF a terceiros, que o cenário
// "Conflito com trecho da base de conhecimento" de RF-018 cita.
const lgpdV2 = [
  ...lgpd,
  "",
  "5. Compartilhamento com terceiros",
  "É proibido enviar CPF ou outros dados pessoais de clientes a terceiros ou a um serviço externo",
  "sem contrato de tratamento de dados aprovado pelo jurídico.",
];

writeFileSync(join(here, "politica-lgpd-v2.pdf"), pdf(textPage(lgpdV2)));

// Página só com um retângulo desenhado, como um PDF escaneado: nenhum operador de texto.
writeFileSync(join(here, "sem-texto.pdf"), pdf("0.9 g\n56 500 483 280 re\nf"));

writeFileSync(
  join(here, "guia-api.md"),
  `# Guia de API

## Paginação

Toda listagem usa paginação por página: os parâmetros são \`page\` e \`pageSize\`, e o tamanho máximo da
página é 50 itens.

## Erros

Erros seguem o formato \`{ code, message }\`. A mensagem vem em português, pronta para exibir.

## Versionamento

A versão da API vai no caminho: \`/v1/pedidos\`.
`,
);

writeFileSync(
  join(here, "guia-api-v2.md"),
  `# Guia de API

## Paginação

Toda listagem usa paginação por cursor: o parâmetro é \`cursor\`, devolvido em \`nextCursor\`, e o tamanho
máximo da página é 200 itens.

## Erros

Erros seguem o formato \`{ code, message, details }\`. A mensagem vem em português, pronta para exibir.

## Versionamento

A versão da API vai no cabeçalho \`Accept-Version\`.
`,
);

// Não precisa ser uma planilha de verdade: basta a extensão e a assinatura de arquivo ZIP.
writeFileSync(
  join(here, "planilha.xlsx"),
  Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00]),
);
