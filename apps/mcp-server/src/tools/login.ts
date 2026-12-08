// /issue-pilot:login — device flow (RFC 8628): `login_start` mostra o endereço e o código; `login_wait`
// consulta a API até o dev confirmar no console, guarda o token e resolve o repositório local.
import type { CliTokenIssued, DeviceAuthorization } from "@issue-pilot/contracts";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { ApiRequestError } from "../api-client.js";
import { errorText, MESSAGES, ToolError } from "../messages.js";
import { PLUGIN_VERSION } from "../version.js";
import { guarded, text, type ToolDeps } from "./shared.js";

const MAX_WAIT_SECONDS = 45;
/** RFC 8628: cada SLOW_DOWN soma 5 s ao intervalo; aqui ele para em 30 s (abaixo dos 45 s de uma chamada). */
const SLOW_DOWN_STEP_MS = 5000;
const MAX_INTERVAL_MS = 30_000;

interface PendingLogin {
  deviceCode: string;
  intervalMs: number;
  expiresAt: number;
  /**
   * Quando a próxima consulta pode sair. Vale entre as chamadas de `login_wait`: a chamada seguinte chega
   * logo depois da anterior, e consultar na hora daria SLOW_DOWN.
   */
  nextPollAt: number;
}

export function registerLoginTools(server: McpServer, deps: ToolDeps): void {
  let pending: PendingLogin | null = null;

  server.registerTool(
    "login_start",
    {
      description:
        "Inicia o login do dev no Issue-Pilot. Devolve o endereço e o código que o dev confirma no console. Depois, chame login_wait.",
      inputSchema: {},
    },
    () =>
      guarded(deps, "read", async () => {
        const started = await deps.api.request<DeviceAuthorization>(
          "POST",
          "/cli/device-authorizations",
          { body: { clientLabel: deps.clientLabel, pluginVersion: PLUGIN_VERSION } },
        );
        const now = deps.now();
        pending = {
          deviceCode: started.deviceCode,
          intervalMs: Math.max(started.interval, 1) * 1000,
          expiresAt: now + started.expiresIn * 1000,
          nextPollAt: now,
        };
        return text(MESSAGES.loginInstruction(started.verificationUri, started.userCode));
      }),
  );

  server.registerTool(
    "login_wait",
    {
      description:
        "Espera o dev confirmar o código no console (até 45 s por chamada). Se responder que ainda aguarda a confirmação, chame de novo.",
      inputSchema: {
        timeoutSeconds: z
          .number()
          .int()
          .min(1)
          .max(MAX_WAIT_SECONDS)
          .optional()
          .describe("Quanto esperar nesta chamada, em segundos (padrão 45)."),
      },
    },
    ({ timeoutSeconds }) =>
      guarded(deps, "read", async () => {
        if (!pending) throw new ToolError(MESSAGES.noLoginInProgress);
        const login = pending;
        const deadline = deps.now() + (timeoutSeconds ?? MAX_WAIT_SECONDS) * 1000;

        for (;;) {
          // A próxima consulta não cabe nesta chamada: espera até o fim dela (a chamada nunca volta na hora,
          // para o comando não repetir login_wait sem pausa) e responde que ainda aguarda.
          if (login.nextPollAt > deadline) {
            const rest = deadline - deps.now();
            if (rest > 0) await deps.sleep(rest);
            return text(MESSAGES.pending);
          }
          const wait = login.nextPollAt - deps.now();
          if (wait > 0) await deps.sleep(wait);
          if (deps.now() >= login.expiresAt) {
            pending = null;
            throw new ToolError(MESSAGES.codeExpired);
          }

          let issued: CliTokenIssued;
          try {
            issued = await deps.api.request<CliTokenIssued>("POST", "/cli/tokens", {
              body: { deviceCode: login.deviceCode },
            });
          } catch (error) {
            if (!(error instanceof ApiRequestError)) throw error;
            if (error.code === "EXPIRED_TOKEN") {
              pending = null;
              throw new ToolError(MESSAGES.codeExpired);
            }
            if (error.code === "SLOW_DOWN") {
              login.intervalMs = Math.min(login.intervalMs + SLOW_DOWN_STEP_MS, MAX_INTERVAL_MS);
            } else if (error.code !== "AUTHORIZATION_PENDING") {
              throw error;
            }
            // Conta a partir da resposta: a API marca a consulta quando a recebe, antes disso.
            login.nextPollAt = deps.now() + login.intervalMs;
            continue;
          }

          pending = null;
          await deps.session.signIn(issued.token);
          return text(await connectedText(deps, issued));
        }
      }),
  );
}

/**
 * Conectado e, na linha seguinte, o vínculo do repositório local. O token já está guardado: se o vínculo não
 * puder ser conferido agora (API fora, por exemplo), a segunda linha diz o motivo e o login vale do mesmo jeito.
 */
async function connectedText(deps: ToolDeps, issued: CliTokenIssued): Promise<string> {
  const connected = MESSAGES.connected(issued.tenant.name, issued.user.email);
  try {
    const { repository } = await deps.session.require("read");
    const link = repository ? MESSAGES.linked(repository.projectName) : MESSAGES.notLinked;
    return [connected, link].join("\n");
  } catch (error) {
    return [connected, errorText(error, "read")].join("\n");
  }
}
