// Segredos nas linhas que a branch acrescentou (feature 013, P10): a verificação própria, para quando o gitleaks
// não está instalado. Formato reconhecível reprova; padrão genérico vai para o relatório como possível segredo, e o
// `security-auditor` confere no código. O valor encontrado nunca sai daqui: só o tipo, o arquivo, a linha e o commit.
// Não é a lista de `redactSecrets` (domínio): aquela apaga por precaução e pode exagerar; esta reprova um gate.
import { GATE_MESSAGES, type GateFinding } from "@issue-pilot/contracts";
import type { AddedLine } from "../git-workspace.js";

/** Formatos que só um segredo tem. */
const CERTAIN: ReadonlyArray<{ kind: string; pattern: RegExp }> = [
  { kind: "AWS", pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { kind: "GitHub", pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})/ },
  { kind: "GitLab", pattern: /\bglpat-[A-Za-z0-9_-]{20,}/ },
  {
    kind: "Slack",
    pattern:
      /\bxox[baprs]-[A-Za-z0-9-]{10,}|\bhooks\.slack\.com\/services\/T\w{6,}\/B\w{6,}\/\w{16,}/,
  },
  { kind: "Google", pattern: /\bAIza[0-9A-Za-z_-]{35}(?![0-9A-Za-z_-])/ },
  { kind: "Stripe", pattern: /\b[sr]k_live_[0-9A-Za-z]{16,}/ },
  { kind: "npm", pattern: /\bnpm_[A-Za-z0-9]{36}\b/ },
  { kind: "Anthropic", pattern: /\bsk-ant-[A-Za-z0-9_-]{20,}/ },
  {
    kind: "OpenAI",
    pattern: /\bsk-(?:(?:proj|svcacct|admin)-[A-Za-z0-9_-]{20,}|[A-Za-z0-9]{48}\b)/,
  },
];

const PRIVATE_KEY = /-----BEGIN (?:[A-Z]+ ){0,3}PRIVATE KEY(?: BLOCK)?-----/;
const KEY_BODY = /[A-Za-z0-9+/=]{40,}/;
/** Linhas entre o cabeçalho de uma chave privada e o conteúdo (ex. `Proc-Type`, `DEK-Info`, linha em branco). */
const KEY_HEADER_LINES = 4;

const NAMES =
  "(?:password|passwd|senha|secret|segredo|token|api[_-]?key|access[_-]?key|client[_-]?secret)";
/** `nome = "valor"`, com o valor entre aspas. */
const QUOTED = new RegExp(`${NAMES}["']?\\s{0,5}[:=]\\s{0,5}(["'\`])([^"'\`\\s]{8,500})\\1`, "i");
/** `NOME=valor` sem aspas, só em arquivos `.env`. */
const ENV_LINE = new RegExp(
  `^\\s*(?:export\\s+)?\\w{0,100}?${NAMES}\\s*=\\s*(\\S{8,500})\\s*$`,
  "i",
);
const ENV_FILE = /(?:^|\/)\.env(?:\.[\w.-]+)?$/;
const SAMPLE_FILE = /\.(?:example|exemplo|sample|template|dist)$/i;
/** `esquema://usuario:senha@host`. */
const URL_PASSWORD = /:\/\/([^\s:/@]{1,100}):([^\s@/]{3,200})@([^\s/:"'`]{1,200})/;
const LOCAL_HOST = /^(?:localhost|127\.0\.0\.1|host\.docker\.internal)$/i;
const JWT = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/;

/** Referência a outro lugar ou texto de exemplo no lugar do valor. */
const PLACEHOLDER =
  /\$\{|\$\(|\{\{|^\$[A-Z_]|^<.*>$|^%.*%$|process\.env|change.?me|example|exemplo|placeholder|your[-_ ]|\bsu[ao][-_ ]|xxxx|\*{3}/i;
const distinct = (value: string) => new Set(value).size;
const looksReal = (value: string) =>
  /[\d!@#$%^&*+=]/.test(value) && !PLACEHOLDER.test(value) && distinct(value) >= 5;

/** Exceção do gitleaks, que vale também aqui; o `security-auditor` confere as que a branch criou. */
const ALLOWED = "gitleaks:allow";

function certainKind(text: string): string | null {
  for (const { kind, pattern } of CERTAIN) {
    const value = pattern.exec(text)?.[0];
    if (value && !/example/i.test(value) && distinct(value) >= 7) return kind;
  }
  return null;
}

function hasPrivateKey(lines: readonly AddedLine[], index: number): boolean {
  const { text, file, commit } = lines[index]!;
  const header = PRIVATE_KEY.exec(text);
  if (!header) return false;
  if (KEY_BODY.test(text.slice(header.index + header[0].length))) return true;
  return lines
    .slice(index + 1, index + 1 + KEY_HEADER_LINES)
    .some((next) => next.file === file && next.commit === commit && KEY_BODY.test(next.text));
}

function possibleKind({ text, file }: AddedLine): string | null {
  const quoted = QUOTED.exec(text)?.[2];
  if (quoted && looksReal(quoted)) return "credencial no código";
  if (ENV_FILE.test(file) && !SAMPLE_FILE.test(file)) {
    const value = ENV_LINE.exec(text)?.[1];
    if (value && looksReal(value)) return "credencial em .env";
  }
  const url = URL_PASSWORD.exec(text);
  if (url && !LOCAL_HOST.test(url[3]!) && url[1] !== url[2] && !PLACEHOLDER.test(url[2]!)) {
    return "senha em URL";
  }
  return JWT.test(text) ? "JWT" : null;
}

/** No máximo um achado por linha, o mais grave. */
export function findSecrets(lines: readonly AddedLine[]): GateFinding[] {
  return lines.flatMap((line, index): GateFinding[] => {
    if (line.text.includes(ALLOWED)) return [];
    const commit = line.commit.slice(0, 7);
    const place = { file: line.file, line: line.line };
    const certain = hasPrivateKey(lines, index) ? "chave privada" : certainKind(line.text);
    if (certain) {
      const message = GATE_MESSAGES.secretFound(commit, certain);
      return [{ severity: "critical", ...place, message }];
    }
    const possible = possibleKind(line);
    if (!possible) return [];
    return [
      { severity: "major", ...place, message: GATE_MESSAGES.possibleSecret(commit, possible) },
    ];
  });
}
