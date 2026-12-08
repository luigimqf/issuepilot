// Guarda do token de CLI na máquina do dev (ADR-0010): cofre do sistema por comando do SO e, quando ele não
// existe ou falha, arquivo com permissão restrita. O token nunca é passado em argumento de comando.
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface TokenStore {
  get(): Promise<string | null>;
  set(token: string): Promise<void>;
  clear(): Promise<void>;
}

/** Arquivo `credentials.json` (0600) em pasta 0700. O token só vale para a API para a qual foi emitido. */
export class FileTokenStore implements TokenStore {
  private readonly file: string;

  constructor(
    private readonly dir: string,
    private readonly apiUrl: string,
  ) {
    this.file = join(dir, "credentials.json");
  }

  async get(): Promise<string | null> {
    return readFor(this.file, this.apiUrl, "token");
  }

  async set(token: string): Promise<void> {
    writePrivate(this.dir, this.file, JSON.stringify({ apiUrl: this.apiUrl, token }));
  }

  async clear(): Promise<void> {
    rmSync(this.file, { force: true });
  }
}

function writePrivate(dir: string, file: string, content: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(file, content, { mode: 0o600 });
  // `mode` só vale na criação: garante a permissão se o arquivo já existia.
  chmodSync(file, 0o600);
}

/** Campo do arquivo de credenciais, só se ele foi gravado para esta API. Arquivo ilegível = sem valor. */
function readFor(file: string, apiUrl: string, field: string): string | null {
  if (!existsSync(file)) return null;
  try {
    const data = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    const value = data[field];
    return data.apiUrl === apiUrl && typeof value === "string" && value ? value : null;
  } catch {
    return null;
  }
}

export interface CommandResult {
  code: number;
  stdout: string;
}

/** Roda um comando do sistema, com entrada opcional pelo stdin. Rejeita se o comando não existe. */
export type CommandRunner = (
  command: string,
  args: string[],
  stdin?: string,
) => Promise<CommandResult>;

const COMMAND_TIMEOUT_MS = 15_000;

export const runCommand: CommandRunner = (command, args, stdin) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    const timer = setTimeout(() => child.kill(), COMMAND_TIMEOUT_MS);
    let stdout = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => (stdout += chunk));
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout });
    });
    child.stdin.on("error", () => undefined);
    child.stdin.end(stdin ?? "");
  });

const SERVICE = "issue-pilot";

const POWERSHELL = ["-NoProfile", "-NonInteractive", "-Command"];
const DPAPI_PROTECT =
  "Add-Type -AssemblyName System.Security; $t = [Console]::In.ReadToEnd(); " +
  "[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect(" +
  "[Text.Encoding]::UTF8.GetBytes($t), $null, 'CurrentUser'))";
const DPAPI_UNPROTECT =
  "Add-Type -AssemblyName System.Security; $b = [Console]::In.ReadToEnd().Trim(); " +
  "[Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect(" +
  "[Convert]::FromBase64String($b), $null, 'CurrentUser'))";

/**
 * Cofre do sistema: Keychain (`security`) no macOS, Secret Service (`secret-tool`) no Linux e, no Windows,
 * arquivo cifrado pelo DPAPI do usuário (PowerShell). A conta do item é a URL da API. O token é entregue
 * pelo stdin do comando.
 */
export class KeychainTokenStore implements TokenStore {
  private readonly dpapiFile: string;

  constructor(
    private readonly platform: string,
    private readonly apiUrl: string,
    private readonly dir: string,
    private readonly run: CommandRunner = runCommand,
  ) {
    this.dpapiFile = join(dir, "credentials.dpapi");
  }

  async get(): Promise<string | null> {
    let result: CommandResult;
    switch (this.platform) {
      case "darwin":
        result = await this.run("security", [
          "find-generic-password",
          "-s",
          SERVICE,
          "-a",
          this.apiUrl,
          "-w",
        ]);
        break;
      case "linux":
        result = await this.run("secret-tool", [
          "lookup",
          "service",
          SERVICE,
          "account",
          this.apiUrl,
        ]);
        break;
      case "win32": {
        const blob = readFor(this.dpapiFile, this.apiUrl, "protected");
        if (!blob) return null;
        result = await this.run("powershell.exe", [...POWERSHELL, DPAPI_UNPROTECT], blob);
        break;
      }
      default:
        return null;
    }
    const token = result.stdout.trim();
    return result.code === 0 && token ? token : null;
  }

  async set(token: string): Promise<void> {
    switch (this.platform) {
      case "darwin": {
        // Modo interativo: o comando (com o token) vai pelo stdin, não pela lista de processos.
        const line = `add-generic-password -U -s ${SERVICE} -a ${quoted(this.apiUrl)} -w ${quoted(token)}\n`;
        return ensure(await this.run("security", ["-i"], line));
      }
      case "linux":
        return ensure(
          await this.run(
            "secret-tool",
            ["store", "--label=Issue-Pilot", "service", SERVICE, "account", this.apiUrl],
            token,
          ),
        );
      case "win32": {
        const result = await this.run("powershell.exe", [...POWERSHELL, DPAPI_PROTECT], token);
        const blob = result.stdout.trim();
        if (result.code !== 0 || !blob) throw new Error("O DPAPI não cifrou o token.");
        writePrivate(
          this.dir,
          this.dpapiFile,
          JSON.stringify({ apiUrl: this.apiUrl, protected: blob }),
        );
        return;
      }
      default:
        throw new Error("Plataforma sem cofre do sistema conhecido.");
    }
  }

  async clear(): Promise<void> {
    switch (this.platform) {
      case "darwin":
        await this.run("security", ["delete-generic-password", "-s", SERVICE, "-a", this.apiUrl]);
        return;
      case "linux":
        await this.run("secret-tool", ["clear", "service", SERVICE, "account", this.apiUrl]);
        return;
      case "win32":
        rmSync(this.dpapiFile, { force: true });
        return;
      default:
        return;
    }
  }
}

function ensure(result: CommandResult): void {
  if (result.code !== 0) throw new Error("O cofre do sistema recusou o token.");
}

/** Argumento entre aspas para o modo interativo do `security` (o token e a URL não têm aspas). */
function quoted(value: string): string {
  if (/["\\\r\n]/.test(value)) throw new Error("Valor inválido para o cofre do sistema.");
  return `"${value}"`;
}

/** Cofre do sistema primeiro; se ele não existe ou falha, o arquivo. Nunca os dois com o mesmo token. */
export class FallbackTokenStore implements TokenStore {
  constructor(
    private readonly primary: TokenStore,
    private readonly fallback: TokenStore,
  ) {}

  async get(): Promise<string | null> {
    const token = await this.primary.get().catch(() => null);
    return token ?? this.fallback.get();
  }

  async set(token: string): Promise<void> {
    try {
      await this.primary.set(token);
    } catch {
      console.error(
        "issue-pilot: cofre do sistema indisponível; o token foi guardado em arquivo com permissão restrita.",
      );
      await this.fallback.set(token);
      return;
    }
    await this.fallback.clear();
  }

  async clear(): Promise<void> {
    await this.primary.clear().catch(() => undefined);
    await this.fallback.clear();
  }
}

export function createTokenStore(config: {
  tokenStore: "keychain" | "file";
  configDir: string;
  apiUrl: string;
}): TokenStore {
  const file = new FileTokenStore(config.configDir, config.apiUrl);
  if (config.tokenStore === "file") return file;
  return new FallbackTokenStore(
    new KeychainTokenStore(process.platform, config.apiUrl, config.configDir),
    file,
  );
}
