"use client";

import {
  INTEGRATION_MESSAGES,
  type IssueState,
  type IssueTrackerStatus,
  type StatusMapping,
} from "@issue-pilot/contracts";
import {
  ISSUE_STATE_LABELS,
  LABEL_MAX_LENGTH,
  MAX_LABELS_PER_STATE,
  normalizeLabels,
} from "@issue-pilot/domain";
import { AlertCircle, Undo2, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition, type KeyboardEvent } from "react";
import { Button } from "@/components/ui/button";
import { ToastProvider, useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import { saveStatusMappingsAction } from "./actions";

// Textos da spec (specs/features/002-integracoes/spec.md › Textos da interface) e do mockup aprovado
// (design/telas/mapeamento-de-status.html).
const HELP =
  "Para cada estado da pipeline, escolha o status do Jira e as labels que o issue-pilot coloca na tarefa. Cada estado precisa de um status ou de ao menos uma label.";

export type JiraAvailability =
  { kind: "available" } | { kind: "disconnected" } | { kind: "unavailable"; message: string };

const SCOPE_HELP = "Estados sem configuração própria seguem o padrão da empresa.";

export interface ScopeProject {
  id: string;
  name: string;
  key: string | null;
}

interface Row {
  state: IssueState;
  externalStatus: string | null;
  externalStatusName: string | null;
  labels: string[];
  /** No escopo de projeto: o estado é sobreposto pelo projeto (senão segue o padrão da empresa). */
  own: boolean;
}

const toRow = (m: StatusMapping): Row => ({
  state: m.state,
  externalStatus: m.externalStatus ?? null,
  externalStatusName: m.externalStatusName ?? null,
  labels: m.labels,
  own: m.source === "project",
});

const toRows = (mappings: StatusMapping[]): Row[] => mappings.map(toRow);

const projectLabel = (p: ScopeProject) => `Projeto: ${p.name}${p.key ? ` (${p.key})` : ""}`;

interface Props {
  projects: ScopeProject[];
  /** Projeto do escopo; `null` = padrão da empresa. */
  projectId: string | null;
  /** Padrão da empresa (para "Usar o padrão" voltar aos valores herdados). */
  tenantMappings: StatusMapping[];
  /** Mapeamento efetivo do escopo. */
  mappings: StatusMapping[];
  statuses: IssueTrackerStatus[];
  jira: JiraAvailability;
  canManageIntegrations: boolean;
}

export function StatusMappingScreen(props: Props) {
  return (
    <ToastProvider>
      <Screen {...props} />
    </ToastProvider>
  );
}

function Screen({
  projects,
  projectId,
  tenantMappings,
  mappings,
  statuses,
  jira,
  canManageIntegrations,
}: Props) {
  const toast = useToast();
  const router = useRouter();
  const inProject = projectId !== null;
  const [pending, startTransition] = useTransition();
  const [saved, setSaved] = useState(() => toRows(mappings));
  const [rows, setRows] = useState(saved);
  const [rowErrors, setRowErrors] = useState<Partial<Record<IssueState, string>>>({});
  const [error, setError] = useState<string | null>(null);
  const dirty = JSON.stringify(rows) !== JSON.stringify(saved);

  const update = (state: IssueState, patch: Partial<Row>) => {
    setRows((current) => current.map((r) => (r.state === state ? { ...r, ...patch } : r)));
    setRowErrors(({ [state]: _cleared, ...rest }) => rest);
  };

  /** "Personalizar" parte dos valores herdados; "Usar o padrão" volta aos do padrão da empresa. */
  const setOwn = (state: IssueState, own: boolean) => {
    const inherited = tenantMappings.find((m) => m.state === state);
    update(state, own || !inherited ? { own } : { ...toRow(inherited), own: false });
  };

  // No projeto só vão as sobreposições; no padrão da empresa, os 12 estados.
  const toSave = inProject ? rows.filter((r) => r.own) : rows;

  const save = () => {
    // Mesma regra do domínio e da API: status ou ao menos uma label em cada estado.
    const missing = Object.fromEntries(
      toSave
        .filter((r) => !r.externalStatus && r.labels.length === 0)
        .map((r) => [r.state, INTEGRATION_MESSAGES.invalidMapping]),
    );
    setRowErrors(missing);
    if (Object.keys(missing).length > 0) {
      setError(INTEGRATION_MESSAGES.invalidMapping);
      return;
    }
    setError(null);
    startTransition(async () => {
      const result = await saveStatusMappingsAction(
        toSave.map(({ state, externalStatus, labels }) => ({ state, externalStatus, labels })),
        projectId,
      );
      if (!result.ok) {
        setError(result.message);
        const index = /^mappings\.(\d+)/.exec(result.field ?? "")?.[1];
        const row = index !== undefined ? toSave[Number(index)] : undefined;
        if (row) setRowErrors({ [row.state]: result.message });
        return;
      }
      const next = toRows(result.data);
      setSaved(next);
      setRows(next);
      toast("Mapeamento salvo.");
    });
  };

  const discard = () => {
    setRows(saved);
    setRowErrors({});
    setError(null);
  };

  return (
    <div>
      <div className="mb-5">
        <h1 className="text-xl font-semibold">Mapeamento de status</h1>
        <p className="mt-1 text-muted-foreground">{HELP}</p>
      </div>

      {projects.length > 0 && (
        <div className="mb-4 flex flex-wrap items-end gap-x-4 gap-y-1">
          <div className="flex flex-col gap-1.5">
            <label htmlFor="escopo" className="text-sm font-medium">
              Escopo
            </label>
            <select
              id="escopo"
              className={cn(fieldClass, "h-9 min-w-[240px] px-2.5")}
              value={projectId ?? ""}
              disabled={pending}
              onChange={(e) =>
                router.push(
                  e.target.value
                    ? `/mapeamento-de-status?projeto=${e.target.value}`
                    : "/mapeamento-de-status",
                )
              }
            >
              <option value="">Padrão da empresa</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {projectLabel(p)}
                </option>
              ))}
            </select>
          </div>
          {inProject && <p className="mb-2 text-sm text-muted-foreground">{SCOPE_HELP}</p>}
        </div>
      )}

      {jira.kind === "disconnected" && (
        <div
          role="status"
          className="mb-4 flex items-start gap-2 rounded-md border border-l-4 border-border border-l-warning px-4 py-3"
        >
          <AlertCircle className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
          <div>
            Conecte o Jira para escolher os status. Enquanto isso, a pipeline usa só as labels.{" "}
            {canManageIntegrations && (
              <Link href="/integracoes" className="text-primary underline">
                Ir para Integrações
              </Link>
            )}
          </div>
        </div>
      )}
      {jira.kind === "unavailable" && <ErrorAlert>{jira.message}</ErrorAlert>}
      {error && <ErrorAlert>{error}</ErrorAlert>}

      <section aria-labelledby="estados-titulo" className="rounded-lg border border-border">
        <div className="flex items-center justify-between border-b border-border px-4 py-3.5">
          <h2 id="estados-titulo" className="text-[15px] font-semibold">
            Estados da pipeline
          </h2>
          <span className="text-muted-foreground">{rows.length} estados</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse">
            <thead>
              <tr className="border-b border-border text-left text-xs text-muted-foreground">
                <th className="px-4 py-2.5 font-medium">Estado</th>
                <th className="px-4 py-2.5 font-medium">Status do Jira</th>
                <th className="px-4 py-2.5 font-medium">Labels</th>
                {inProject && <th className="px-4 py-2.5 font-medium">Origem</th>}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <MappingRow
                  key={row.state}
                  row={row}
                  statuses={statuses}
                  statusesEnabled={jira.kind === "available"}
                  inProject={inProject}
                  error={rowErrors[row.state]}
                  onChange={(patch) => update(row.state, patch)}
                  onOwnChange={(own) => setOwn(row.state, own)}
                />
              ))}
            </tbody>
          </table>
        </div>
        <p className="m-0 px-4 pt-2 text-xs text-muted-foreground">
          Labels: sem espaços, até 100 caracteres; Enter adiciona. Repetidas são ignoradas.
        </p>
        <div className="flex justify-end gap-2 border-t border-border px-4 py-3.5">
          <Button variant="outline" disabled={!dirty || pending} onClick={discard}>
            Descartar alterações
          </Button>
          <Button disabled={pending} onClick={save}>
            Salvar
          </Button>
        </div>
      </section>
    </div>
  );
}

function ErrorAlert({ children }: { children: string }) {
  return (
    <div
      role="alert"
      className="mb-4 flex items-start gap-2 rounded-md border border-l-4 border-border border-l-danger px-4 py-3"
    >
      <AlertCircle className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden />
      <div>{children}</div>
    </div>
  );
}

const fieldClass =
  "rounded-md border border-border bg-background text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

function MappingRow({
  row,
  statuses,
  statusesEnabled,
  inProject,
  error,
  onChange,
  onOwnChange,
}: {
  row: Row;
  statuses: IssueTrackerStatus[];
  statusesEnabled: boolean;
  inProject: boolean;
  error: string | undefined;
  onChange: (patch: Partial<Row>) => void;
  onOwnChange: (own: boolean) => void;
}) {
  // No projeto, o estado herdado fica só leitura até "Personalizar".
  const inherited = inProject && !row.own;
  const [draft, setDraft] = useState("");
  const [labelError, setLabelError] = useState<string | null>(null);
  const label = ISSUE_STATE_LABELS[row.state];
  const errorId = `erro-${row.state}`;

  // O status salvo continua visível mesmo se o Jira não o listar (ou estiver fora).
  const options = statuses
    .filter((s): s is { id: string; name: string } => Boolean(s.id && s.name))
    .map((s) => ({ id: s.id, name: s.name }));
  if (row.externalStatus && !options.some((o) => o.id === row.externalStatus)) {
    options.push({ id: row.externalStatus, name: row.externalStatusName ?? row.externalStatus });
  }

  const addLabel = () => {
    const value = draft.trim();
    if (!value) return;
    if (/\s/.test(value) || value.length > LABEL_MAX_LENGTH) {
      setLabelError(INTEGRATION_MESSAGES.invalidLabel);
      return;
    }
    const labels = normalizeLabels([...row.labels, value]);
    if (labels.length > MAX_LABELS_PER_STATE) {
      setLabelError(INTEGRATION_MESSAGES.tooManyLabels);
      return;
    }
    setLabelError(null);
    setDraft("");
    onChange({ labels });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      addLabel();
    } else if (event.key === "Backspace" && draft === "" && row.labels.length > 0) {
      onChange({ labels: row.labels.slice(0, -1) });
    }
  };

  const message = error ?? labelError;

  return (
    <tr
      aria-label={`${label} (${row.state})`}
      className={cn(
        "border-b border-border last:border-b-0",
        error && "bg-danger/5",
        inherited && "text-muted-foreground",
      )}
    >
      <td className="px-4 py-2.5 align-top">
        <div className="flex flex-col">
          <span>{label}</span>
          <span className="font-mono text-xs text-muted-foreground">({row.state})</span>
        </div>
      </td>
      <td className="px-4 py-2.5 align-top">
        <select
          aria-label={`Status do Jira para ${label}`}
          className={cn(fieldClass, "h-9 min-w-[180px] px-2.5")}
          disabled={!statusesEnabled || inherited}
          value={row.externalStatus ?? ""}
          onChange={(e) => {
            const id = e.target.value || null;
            onChange({
              externalStatus: id,
              externalStatusName: options.find((o) => o.id === id)?.name ?? null,
            });
          }}
        >
          <option value="">Nenhum (só labels)</option>
          {options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </select>
      </td>
      <td className="px-4 py-2.5 align-top">
        <div
          className={cn(
            fieldClass,
            "flex min-h-9 min-w-[220px] flex-wrap items-center gap-1 px-1.5 py-1",
            message && "border-danger",
          )}
        >
          {row.labels.map((l) => (
            <span
              key={l}
              className="inline-flex items-center gap-1 rounded-full border border-border px-2 font-mono text-[11px]"
            >
              {l}
              {!inherited && (
                <button
                  type="button"
                  aria-label={`Remover label ${l}`}
                  className="text-muted-foreground hover:text-foreground"
                  onClick={() => onChange({ labels: row.labels.filter((x) => x !== l) })}
                >
                  <X className="size-3" aria-hidden />
                </button>
              )}
            </span>
          ))}
          <input
            type="text"
            aria-label={`Adicionar label para ${label}`}
            aria-invalid={message ? true : undefined}
            aria-describedby={message ? errorId : undefined}
            disabled={inherited}
            className="h-6.5 min-w-20 flex-1 border-0 bg-transparent px-1 text-sm outline-none"
            placeholder={row.labels.length === 0 ? `ip:${row.state}` : undefined}
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              setLabelError(null);
            }}
            onKeyDown={onKeyDown}
            onBlur={addLabel}
          />
        </div>
        {message && (
          <span id={errorId} className="mt-1 flex items-center gap-1 text-xs text-danger">
            <AlertCircle className="size-3" aria-hidden />
            {message}
          </span>
        )}
      </td>
      {inProject && (
        <td className="px-4 py-2.5 align-top whitespace-nowrap">
          {row.own ? (
            <>
              <span className="mr-1 text-sm font-medium text-foreground">Definido no projeto</span>
              <Button
                size="sm"
                variant="ghost"
                aria-label={`Voltar ao padrão em ${label}`}
                onClick={() => onOwnChange(false)}
              >
                <Undo2 aria-hidden />
                Usar o padrão
              </Button>
            </>
          ) : (
            <>
              <span className="mr-1 text-sm">Padrão da empresa</span>
              <Button
                size="sm"
                variant="ghost"
                aria-label={`Personalizar ${label}`}
                onClick={() => onOwnChange(true)}
              >
                Personalizar
              </Button>
            </>
          )}
        </td>
      )}
    </tr>
  );
}
