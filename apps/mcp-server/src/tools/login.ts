// /issue-pilot:login — device flow (RFC 8628): `login_start` mostra o endereço e o código; `login_wait`
// consulta a API até o dev confirmar no console, guarda o token e resolve o repositório local.
import type { CliTokenIssued, DeviceAuthorization } from "@issue-pilot/contracts";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { ApiRequestError } from "../api-client.js";
import { MESSAGES, ToolError } from "../messages.js";
import { PLUGIN_VERSION } from "../version.js";
import { guarded, text, type ToolDeps } from "./shared.js";

const MAX_WAIT_SECONDS = 45;

interface PendingLogin {
  deviceCode: string;
  intervalMs: number;
  expiresAt: number;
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
        pending = {
          deviceCode: started.deviceCode,
          intervalMs: Math.max(started.interval, 1) * 1000,
          expiresAt: Date.now() + started.expiresIn * 1000,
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
        const budgetMs = (timeoutSeconds ?? MAX_WAIT_SECONDS) * 1000;
        let waitedMs = 0;

        for (;;) {
          if (Date.now() >= login.expiresAt) {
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
            // RFC 8628: SLOW_DOWN pede 5 s a mais entre as consultas, daqui em diante.
            if (error.code === "SLOW_DOWN") login.intervalMs += 5000;
            else if (error.code !== "AUTHORIZATION_PENDING") throw error;
            if (waitedMs + login.intervalMs > budgetMs) return text(MESSAGES.pending);
            await deps.sleep(login.intervalMs);
            waitedMs += login.intervalMs;
            continue;
          }

          pending = null;
          await deps.session.signIn(issued.token);
          const lines = [MESSAGES.connected(issued.tenant.name, issued.user.email)];
          const { repository } = await deps.session.require("read");
          lines.push(repository ? MESSAGES.linked(repository.projectName) : MESSAGES.notLinked);
          return text(lines.join("\n"));
        }
      }),
  );
}
