"use client";

import type { DeviceAuthorizationPreview } from "@issue-pilot/contracts";
import { CheckCircle2 } from "lucide-react";
import Link from "next/link";
import { useState, useTransition, type ReactNode } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Alert, FieldError, inputClass } from "@/components/ui/form";
import { cn } from "@/lib/cn";
import { approveDeviceAction } from "./actions";

// Textos da spec (specs/features/007-login-cli-mcp/spec.md › Textos da interface) e do mockup aprovado.
const INTRO = "Confirme o código exibido no seu terminal.";
const CONFIRM_HELP =
  "Só confirme se foi você quem rodou /issue-pilot:login neste computador. Quem confirma dá ao terminal o mesmo acesso que você tem no Issue-Pilot.";
const ALREADY_HELP =
  "Se não foi você, rode /issue-pilot:login de novo no terminal para gerar outro código.";

export type ActivateView =
  | { kind: "entry"; typed?: string; fieldError?: string; alert?: string }
  | { kind: "confirm"; preview: DeviceAuthorizationPreview }
  | { kind: "already"; message: string };

const cardClass = "max-w-[480px] rounded-lg border border-border p-4";

export function ActivateScreen({ view }: { view: ActivateView }) {
  return (
    <>
      <h1 className="mb-5 text-xl font-semibold">Ativar o terminal</h1>
      {view.kind === "entry" && <CodeEntry {...view} />}
      {view.kind === "confirm" && <Confirm preview={view.preview} />}
      {view.kind === "already" && <AlreadyConfirmed message={view.message} />}
    </>
  );
}

/** Formulário GET: o código vai para a própria tela (`?code=`), que consulta a API no servidor. */
function CodeEntry({
  typed,
  fieldError,
  alert,
}: {
  typed?: string;
  fieldError?: string;
  alert?: string;
}) {
  return (
    <>
      {alert && <Alert>{alert}</Alert>}
      <section aria-label="Código do terminal" className={cardClass}>
        <p className="mb-4">{INTRO}</p>
        <form action="/cli/ativar" method="get" noValidate>
          <div className="mb-4 flex flex-col gap-1.5">
            <label htmlFor="codigo" className="text-sm font-medium">
              Código
            </label>
            <input
              // O campo volta com o que a pessoa digitou quando o código não vale.
              key={typed ?? ""}
              id="codigo"
              name="code"
              type="text"
              defaultValue={typed ?? ""}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              maxLength={16}
              placeholder="ABCD-1234"
              aria-invalid={fieldError ? true : undefined}
              aria-describedby={fieldError ? "codigo-ajuda codigo-erro" : "codigo-ajuda"}
              className={cn(inputClass, "h-11 font-mono text-lg tracking-widest uppercase")}
            />
            <span id="codigo-ajuda" className="text-xs text-muted-foreground">
              São 8 letras e números, no formato ABCD-1234.
            </span>
            {fieldError && <FieldError id="codigo-erro">{fieldError}</FieldError>}
          </div>
          <div className="flex justify-end">
            <Button type="submit">Continuar</Button>
          </div>
        </form>
      </section>
    </>
  );
}

function Confirm({ preview }: { preview: DeviceAuthorizationPreview }) {
  const current = preview.tenants.find((t) => t.current) ?? preview.tenants[0]!;
  const [tenantId, setTenantId] = useState(current.id);
  const [pending, startTransition] = useTransition();
  const [failure, setFailure] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<"confirmed" | { already: string } | null>(null);
  const several = preview.tenants.length > 1;

  function confirm() {
    startTransition(async () => {
      // Com uma empresa só, a API usa a da sessão.
      const result = await approveDeviceAction(preview.userCode, several ? tenantId : null);
      if (result.ok) setOutcome("confirmed");
      else if (result.status === 410) setOutcome({ already: result.message });
      else setFailure(result.message);
    });
  }

  if (outcome === "confirmed") return <Confirmed />;
  if (outcome) return <AlreadyConfirmed message={outcome.already} />;

  return (
    <>
      {failure && <Alert>{failure}</Alert>}
      <section aria-label="Confirmar o terminal" className={cardClass}>
        <p className="mb-4">{INTRO}</p>
        <dl className="mb-4 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1.5 text-sm">
          <Row label="Código">
            <span className="font-mono">{preview.userCode}</span>
          </Row>
          <Row label="Computador">{preview.clientLabel}</Row>
          <Row label="Versão do plugin">{preview.pluginVersion}</Row>
          {!several && <Row label="Empresa">{current.name}</Row>}
        </dl>

        {several && (
          <fieldset className="mb-4">
            <legend className="mb-2 text-sm font-medium">
              Para qual empresa você quer conectar este terminal?
            </legend>
            <div className="flex flex-col gap-2">
              {preview.tenants.map((tenant) => (
                <label
                  key={tenant.id}
                  className="flex cursor-pointer items-center gap-2 rounded-md border border-border px-3 py-2.5 text-sm has-checked:border-primary"
                >
                  <input
                    type="radio"
                    name="empresa"
                    value={tenant.id}
                    checked={tenantId === tenant.id}
                    onChange={() => setTenantId(tenant.id)}
                  />
                  {tenant.name}
                  {tenant.current && (
                    <span className="text-muted-foreground">· empresa em que você está agora</span>
                  )}
                </label>
              ))}
            </div>
          </fieldset>
        )}

        <p className="mb-4 text-xs text-muted-foreground">{CONFIRM_HELP}</p>
        <div className="flex justify-end gap-2">
          <Link href="/cli/ativar" className={buttonVariants({ variant: "outline" })}>
            Cancelar
          </Link>
          <Button onClick={confirm} disabled={pending}>
            Confirmar
          </Button>
        </div>
      </section>
    </>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-medium break-words">{children}</dd>
    </>
  );
}

function Confirmed() {
  return (
    <section aria-labelledby="pronto-titulo" className={cardClass}>
      <div role="status" className="flex items-start gap-3">
        <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-success" aria-hidden />
        <div>
          <h2 id="pronto-titulo" className="mb-1 text-[15px] font-semibold">
            Pronto! Volte ao terminal.
          </h2>
          <p className="text-sm text-muted-foreground">
            Você pode fechar esta aba. Para desconectar este computador depois, abra{" "}
            <Link href="/meus-dispositivos" className="text-foreground underline">
              Meus dispositivos
            </Link>
            .
          </p>
        </div>
      </div>
    </section>
  );
}

function AlreadyConfirmed({ message }: { message: string }) {
  return (
    <section aria-label="Código já confirmado" className={cardClass}>
      <Alert>{message}</Alert>
      <p className="mb-4 text-sm text-muted-foreground">{ALREADY_HELP}</p>
      <div className="flex justify-end">
        <Link href="/cli/ativar" className={buttonVariants({ variant: "outline" })}>
          Informar outro código
        </Link>
      </div>
    </section>
  );
}
