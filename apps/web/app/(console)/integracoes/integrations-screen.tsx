"use client";

import type { Integration, IntegrationProvider } from "@issue-pilot/contracts";
import { AlertCircle, Check, ExternalLink, Info, RefreshCw } from "lucide-react";
import { useEffect, useState, useTransition, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { ToastProvider, useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import { disconnectAction, startConnectionAction, testConnectionAction } from "./actions";
import type { ConnectionResult } from "./connection-results";

// Textos da spec (specs/features/002-integracoes/spec.md › Textos da interface) e do mockup aprovado
// (design/telas/integracoes.html).
const NAMES: Record<IntegrationProvider, string> = { jira: "Jira", github: "GitHub" };
const HELP =
  "Conecte as ferramentas que sua equipe já usa. Você não precisa copiar tokens: autorize na própria ferramenta.";

const missingScopesText = (scopes: readonly string[]) =>
  `Faltam permissões: ${scopes.join(", ")}. Reconecte e aceite todas as permissões.`;

const DATE_FORMAT = new Intl.DateTimeFormat("pt-BR", {
  timeZone: "America/Sao_Paulo",
  dateStyle: "short",
  timeStyle: "short",
});
const formatDate = (iso: string) => DATE_FORMAT.format(new Date(iso));

type Tone = "success" | "info" | "warning" | "danger";

/** `resultado=erro` sem fornecedor reconhecido (spec 002 › Textos da interface). */
const GENERIC_CONNECT_ERROR = "Não foi possível conectar a integração. Tente de novo.";

function outcomeMessage(
  result: ConnectionResult,
  provider: IntegrationProvider,
  integration: Integration | undefined,
): { tone: Tone; text: string } {
  const name = NAMES[provider];
  switch (result) {
    case "conectado":
      return { tone: "success", text: `${name} conectado.` };
    case "cancelado":
      return { tone: "info", text: `A conexão com o ${name} foi cancelada.` };
    case "escopos":
      return { tone: "danger", text: missingScopesText(integration?.missingScopes ?? []) };
    case "instalacao_em_uso":
      return {
        tone: "danger",
        text: "Esta instalação do GitHub já está conectada a outra conta do issue-pilot.",
      };
    case "pedido_enviado":
      return {
        tone: "warning",
        text: "Pedido enviado ao dono da organização no GitHub. Depois da aprovação, clique em Conectar GitHub de novo.",
      };
    case "varios_sites":
      return {
        tone: "warning",
        text: "Sua conta do Jira tem acesso a mais de um site. Remova o acesso do issue-pilot aos outros sites em id.atlassian.com e conecte de novo.",
      };
    // {site}: o mesmo rótulo "Site" do card, da integração Jira carregada (em `outro_site`, o site conectado;
    // em `site_trocado`, o novo). Nos dois casos o GET /integrations devolve a linha Jira.
    case "outro_site":
      return {
        tone: "danger",
        text: `Esta conta do Jira não tem acesso ao site já conectado (${siteOf(integration)}). Para trocar de site, desconecte o Jira e conecte de novo.`,
      };
    case "site_trocado":
      return {
        tone: "warning",
        text: `Jira conectado no site ${siteOf(integration)}. Os status do mapeamento eram do site anterior e foram limpos; escolha os status de novo em Mapeamento de status.`,
      };
    case "erro":
      return { tone: "danger", text: `Não foi possível conectar o ${name}. Tente de novo.` };
  }
}

const TONE_CLASSES: Record<Tone, { border: string; icon: string }> = {
  success: { border: "border-l-success", icon: "text-success" },
  info: { border: "border-l-primary", icon: "text-primary" },
  warning: { border: "border-l-warning", icon: "text-warning" },
  danger: { border: "border-l-danger", icon: "text-danger" },
};

function Alert({
  tone,
  children,
  className,
}: {
  tone: Tone;
  children: ReactNode;
  className?: string;
}) {
  const Icon = tone === "success" ? Check : tone === "danger" ? AlertCircle : Info;
  return (
    <div
      role={tone === "danger" ? "alert" : "status"}
      className={cn(
        "flex items-start gap-2 rounded-md border border-l-4 border-border px-4 py-3",
        TONE_CLASSES[tone].border,
        className,
      )}
    >
      <Icon className={cn("mt-0.5 size-4 shrink-0", TONE_CLASSES[tone].icon)} aria-hidden />
      <div>{children}</div>
    </div>
  );
}

interface Props {
  integrations: Integration[];
  /** `provider` nulo só com `erro`: a volta chegou num callback de fornecedor não reconhecido. */
  outcome: { result: ConnectionResult; provider: IntegrationProvider | null } | null;
}

export function IntegrationsScreen(props: Props) {
  return (
    <ToastProvider>
      <Screen {...props} />
    </ToastProvider>
  );
}

function Screen({ integrations, outcome }: Props) {
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState(outcome);
  const byProvider = (provider: IntegrationProvider) =>
    integrations.find((i) => i.provider === provider);

  // O aviso da volta do fornecedor fica na tela; a URL perde a query para não repetir ao recarregar.
  useEffect(() => {
    if (outcome) window.history.replaceState(null, "", "/integracoes");
  }, [outcome]);

  const clearMessages = () => {
    setError(null);
    setBanner(null);
  };

  const message = !banner
    ? null
    : banner.provider
      ? outcomeMessage(banner.result, banner.provider, byProvider(banner.provider))
      : { tone: "danger" as const, text: GENERIC_CONNECT_ERROR };

  return (
    <div>
      <div className="mb-5">
        <h1 className="text-xl font-semibold">Integrações</h1>
        <p className="mt-1 text-muted-foreground">{HELP}</p>
      </div>

      {message && (
        <Alert tone={message.tone} className="mb-4">
          {message.text}
        </Alert>
      )}
      {error && (
        <Alert tone="danger" className="mb-4">
          {error}
        </Alert>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        {(["jira", "github"] as const).map((provider) => (
          <ProviderCard
            key={provider}
            provider={provider}
            integration={byProvider(provider)}
            onAction={clearMessages}
            onError={setError}
          />
        ))}
      </div>
    </div>
  );
}

const SUBTITLES: Record<IntegrationProvider, string> = {
  jira: "Tarefas e status",
  github: "Repositórios e pull requests",
};
const DISCONNECTED_HELP: Record<IntegrationProvider, string> = {
  jira: "Conecte o Jira para a pipeline ler as tarefas e atualizar o status.",
  github: "Instale o app do issue-pilot na organização do GitHub e escolha os repositórios.",
};

function StatusPill({ status }: { status: Integration["status"] }) {
  const { label, dot } = {
    connected: { label: "Conectada", dot: "bg-success" },
    error: { label: "Com erro", dot: "bg-danger" },
    disconnected: { label: "Desconectada", dot: "bg-muted-foreground" },
  }[status];
  return (
    <span className="inline-flex items-center gap-1.5 text-[13px]">
      <span aria-hidden className={cn("size-2 rounded-full", dot)} />
      {label}
    </span>
  );
}

const siteOf = (integration: Integration | undefined) =>
  integration ? accountLink(integration).label : "";

function accountLink(integration: Integration): { label: string; href: string } {
  if (integration.provider === "jira") {
    try {
      return {
        label: new URL(integration.externalAccount).host,
        href: integration.externalAccount,
      };
    } catch {
      return { label: integration.externalAccount, href: integration.externalAccount };
    }
  }
  return {
    label: integration.externalAccount,
    href: `https://github.com/${encodeURIComponent(integration.externalAccount)}`,
  };
}

function ProviderCard({
  provider,
  integration,
  onAction,
  onError,
}: {
  provider: IntegrationProvider;
  integration: Integration | undefined;
  onAction: () => void;
  onError: (message: string) => void;
}) {
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  const [confirming, setConfirming] = useState(false);
  const name = NAMES[provider];
  const status = integration?.status ?? "disconnected";
  const active = integration && status !== "disconnected" ? integration : null;
  const titleId = `integracao-${provider}`;

  const connect = () => {
    onAction();
    startTransition(async () => {
      const result = await startConnectionAction(provider);
      if (result.ok) window.location.assign(result.data);
      else onError(result.message);
    });
  };

  const test = (id: string) => {
    onAction();
    startTransition(async () => {
      const result = await testConnectionAction(id);
      if (!result.ok) onError(result.message);
      else if (result.data.status === "connected") toast(`Conexão com o ${name} funcionando.`);
    });
  };

  const disconnect = (id: string) => {
    onAction();
    startTransition(async () => {
      const result = await disconnectAction(id);
      setConfirming(false);
      if (!result.ok) onError(result.message);
    });
  };

  const account = active ? accountLink(active) : null;
  const missing = active?.missingScopes ?? [];

  return (
    <section aria-labelledby={titleId} className="rounded-lg border border-border">
      <div className="flex items-center justify-between gap-4 border-b border-border px-4 py-3.5">
        <div className="flex items-center gap-2.5">
          <span
            aria-hidden
            className="grid size-8 place-items-center rounded-md border border-border text-[13px] font-bold"
          >
            {provider === "jira" ? "J" : "GH"}
          </span>
          <div>
            <h2 id={titleId} className="text-[15px] font-semibold">
              {name}
            </h2>
            <div className="text-xs text-muted-foreground">{SUBTITLES[provider]}</div>
          </div>
        </div>
        <StatusPill status={status} />
      </div>

      <div className="flex flex-col gap-3 p-4">
        {active && (active.lastTestError || missing.length > 0) && (
          <Alert tone="danger">
            {active.lastTestError && <div>{active.lastTestError}</div>}
            {missing.length > 0 && (
              <div className={cn(active.lastTestError && "text-muted-foreground")}>
                {missingScopesText(missing)}
              </div>
            )}
          </Alert>
        )}

        {active && account ? (
          <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-[13px]">
            <dt className="text-muted-foreground">
              {provider === "jira" ? "Site" : "Organização"}
            </dt>
            <dd className="min-w-0 break-words">
              <a
                href={account.href}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-primary underline"
              >
                {account.label}
                <ExternalLink className="size-3" aria-hidden />
              </a>
            </dd>
            {active.connectedBy && active.connectedAt && (
              <>
                <dt className="text-muted-foreground">Conectada por</dt>
                <dd>
                  {active.connectedBy.name} · {formatDate(active.connectedAt)}
                </dd>
              </>
            )}
            <dt className="text-muted-foreground">Último teste</dt>
            <dd>
              {active.lastTestedAt
                ? `${formatDate(active.lastTestedAt)} · ${active.lastTestError ? "falhou" : "ok"}`
                : "Nunca testada"}
            </dd>
          </dl>
        ) : (
          <p className="text-muted-foreground">{DISCONNECTED_HELP[provider]}</p>
        )}

        <div className="flex flex-wrap gap-2">
          {active ? (
            <>
              <Button variant="outline" disabled={pending} onClick={() => test(active.id)}>
                <RefreshCw aria-hidden className={cn(pending && "animate-spin")} />
                Testar conexão
              </Button>
              {status === "error" && (
                <Button disabled={pending} onClick={connect}>
                  Reconectar
                </Button>
              )}
              <Button
                variant="ghost"
                className="text-danger"
                disabled={pending}
                onClick={() => setConfirming(true)}
              >
                Desconectar
              </Button>
            </>
          ) : (
            <Button disabled={pending} onClick={connect}>
              Conectar {name}
            </Button>
          )}
        </div>
      </div>

      {active && (
        <Dialog open={confirming} onOpenChange={setConfirming}>
          <DialogContent
            title={`Desconectar ${name}?`}
            description={
              provider === "github"
                ? `A pipeline vai parar de sincronizar com o GitHub e o app do issue-pilot será desinstalado da organização ${active.externalAccount}. Deseja continuar?`
                : `A pipeline vai parar de sincronizar com o ${name}. Deseja continuar?`
            }
          >
            <div className="flex justify-end gap-2 px-5 pt-4 pb-5">
              <DialogClose asChild>
                <Button variant="outline">Cancelar</Button>
              </DialogClose>
              <Button
                variant="destructive"
                disabled={pending}
                onClick={() => disconnect(active.id)}
              >
                Desconectar
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </section>
  );
}
