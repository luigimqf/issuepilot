import { CLI_MESSAGES, type DeviceAuthorizationPreview } from "@issue-pilot/contracts";
import { normalizeUserCode } from "@issue-pilot/domain";
import { apiFetch } from "@/lib/api";
import { loadMe } from "@/lib/me";
import { ActivateScreen } from "./activate-screen";

export const metadata = { title: "Ativar o terminal — issue-pilot" };

/**
 * Tela de ativação do CLI (RF-011; mockup design/telas/ativar-cli.html): o endereço que o /issue-pilot:login
 * mostra no terminal. Com `?code=`, mostra a máquina que pediu o código e a pessoa confirma.
 */
export default async function ActivatePage({
  searchParams,
}: {
  searchParams: Promise<{ code?: string | string[] }>;
}) {
  const me = await loadMe();
  if (me.kind !== "ok") return null;

  const { code } = await searchParams;
  const typed = (Array.isArray(code) ? code[0] : code)?.trim() ?? "";
  if (!typed) return <ActivateScreen view={{ kind: "entry" }} />;

  const userCode = normalizeUserCode(typed);
  if (!userCode) {
    return (
      <ActivateScreen view={{ kind: "entry", typed, fieldError: CLI_MESSAGES.invalidUserCode }} />
    );
  }

  const preview = await apiFetch<DeviceAuthorizationPreview>(
    `/cli/device-authorizations/${userCode}`,
  );
  if (preview.ok) return <ActivateScreen view={{ kind: "confirm", preview: preview.data }} />;
  switch (preview.status) {
    case 404:
      return (
        <ActivateScreen
          view={{ kind: "entry", typed: userCode, fieldError: preview.error.message }}
        />
      );
    case 410:
      return <ActivateScreen view={{ kind: "already", message: preview.error.message }} />;
    case 429:
      return (
        <ActivateScreen view={{ kind: "entry", typed: userCode, alert: preview.error.message }} />
      );
    default:
      throw new Error(`Não foi possível carregar o código (HTTP ${preview.status}).`);
  }
}
