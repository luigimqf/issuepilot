"use client";

import type { Override, ScopeChange } from "@issue-pilot/contracts";
import { FileText, Inbox } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useRef, useState, useTransition, type KeyboardEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { Alert, textareaClass } from "@/components/ui/form";
import { ToastProvider, useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import { formatDate, formatTime } from "@/lib/dates";
import { decideOverrideAction, decideScopeChangeAction } from "./actions";
import {
  APPROVAL_DECISIONS,
  APPROVAL_TEXTS as T,
  approvalsHref,
  type ApprovalDecision,
  type ApprovalTab,
} from "./approval-options";

const NOTE_MAX = 5000;
const CHECKPOINT_NUMBER = { plan: 1, implementation: 2, pull_request: 3 } as const;
const tagClass =
  "inline-flex items-center gap-1.5 rounded-full border border-border px-2 py-px text-xs whitespace-nowrap";

/** O que está sendo decidido no diálogo aberto. */
interface Pending {
  decision: ApprovalDecision;
  id: string;
  /** "PAG-42 · Nunca registrar dados pessoais em logs (v3)". */
  subject: string;
}

interface Props {
  tab: ApprovalTab;
  tabs: readonly ApprovalTab[];
  overrides: Override[];
  scopeChanges: ScopeChange[];
  loadFailed: boolean;
}

export function ApprovalsScreen(props: Props) {
  return (
    <ToastProvider>
      <Screen {...props} />
    </ToastProvider>
  );
}

/** A regra ou o documento do pedido, como a tela o cita. */
const overrideTarget = (override: Override) =>
  override.document
    ? `${override.document.title} · versão ${override.document.version}`
    : `${override.ruleTitle ?? ""} (v${override.ruleVersion ?? ""})`;

function Screen({ tab, tabs, overrides, scopeChanges, loadFailed }: Props) {
  const router = useRouter();
  const toast = useToast();
  const id = useId();
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [pending, setPending] = useState<Pending | null>(null);
  const counts = { overrides: overrides.length, escopo: scopeChanges.length };

  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const next = (index + step + tabs.length) % tabs.length;
    tabRefs.current[next]?.focus();
    router.push(approvalsHref(tabs[next]!));
  };

  return (
    <>
      <div className="mb-4">
        <h1 className="text-xl font-semibold">{T.title}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{T.subtitle}</p>
      </div>
      {loadFailed && <Alert>{T.loadFailed}</Alert>}

      <div role="tablist" aria-label={T.title} className="mb-4 flex gap-1 border-b border-border">
        {tabs.map((item, index) => {
          const selected = item === tab;
          return (
            <button
              key={item}
              ref={(element) => {
                tabRefs.current[index] = element;
              }}
              type="button"
              role="tab"
              id={`${id}-tab-${item}`}
              aria-selected={selected}
              aria-controls={selected ? `${id}-panel` : undefined}
              tabIndex={selected ? 0 : -1}
              onKeyDown={(event) => onTabKeyDown(event, index)}
              onClick={() => router.push(approvalsHref(item))}
              className={cn(
                "-mb-px border-b-2 border-transparent px-3 py-2 text-sm font-medium text-muted-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
                selected && "border-primary text-foreground",
              )}
            >
              {T.tabLabel[item](counts[item])}
            </button>
          );
        })}
      </div>

      <section role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-tab-${tab}`}>
        <p className="mb-4 text-sm text-muted-foreground">{T.tabHelp[tab]}</p>
        {counts[tab] === 0 ? (
          <div className="mb-4 rounded-lg border border-border px-4 py-10 text-center text-sm text-muted-foreground">
            <Inbox className="mx-auto mb-2 size-7" aria-hidden />
            <div className="font-semibold text-foreground">{T.empty[tab].title}</div>
            <div>{T.empty[tab].help}</div>
          </div>
        ) : (
          <ul aria-label={T.listLabel[tab]} className="mb-4 rounded-lg border border-border">
            {tab === "overrides"
              ? overrides.map((override) => (
                  <OverrideItem key={override.id} override={override} onDecide={setPending} />
                ))
              : scopeChanges.map((change) => (
                  <ScopeChangeItem key={change.id} change={change} onDecide={setPending} />
                ))}
          </ul>
        )}
      </section>

      <DecisionDialog
        pending={pending}
        onClose={() => setPending(null)}
        onDone={(message) => {
          setPending(null);
          toast(message);
          router.refresh();
        }}
      />
    </>
  );
}

function Item({
  issueKey,
  checkpoint,
  actions,
  meta,
  rows,
  footer,
}: {
  issueKey: string;
  checkpoint: keyof typeof CHECKPOINT_NUMBER;
  actions: ReactNode;
  meta: ReactNode;
  rows: Array<[label: string, value: string]>;
  footer: string;
}) {
  return (
    <li className="border-b border-border px-4 py-3.5 last:border-b-0">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-semibold">{issueKey}</h2>
        <span className={tagClass}>{T.checkpoint(CHECKPOINT_NUMBER[checkpoint])}</span>
        <div className="flex w-full gap-1.5 sm:ml-auto sm:w-auto">{actions}</div>
      </div>
      <div className="my-1.5 flex flex-wrap items-center gap-1.5 text-sm">{meta}</div>
      <dl className="mt-2 grid max-w-[90ch] grid-cols-[max-content_1fr] gap-x-3 gap-y-1 text-sm">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="pt-px text-xs font-medium">{label}</dt>
            <dd className="whitespace-pre-line">{value}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-2 text-xs text-muted-foreground">{footer}</p>
    </li>
  );
}

function OverrideItem({
  override,
  onDecide,
}: {
  override: Override;
  onDecide: (pending: Pending) => void;
}) {
  const subject = `${override.issueKey} · ${overrideTarget(override)}`;
  const decide = (decision: ApprovalDecision) => onDecide({ decision, id: override.id, subject });
  return (
    <Item
      issueKey={override.issueKey}
      checkpoint={override.checkpoint}
      actions={
        <>
          <Button
            size="sm"
            aria-label={`Aprovar override de ${override.issueKey}`}
            onClick={() => decide("override.approved")}
          >
            {APPROVAL_DECISIONS["override.approved"].action}
          </Button>
          <Button
            size="sm"
            variant="outline"
            aria-label={`Negar override de ${override.issueKey}`}
            onClick={() => decide("override.denied")}
          >
            {APPROVAL_DECISIONS["override.denied"].action}
          </Button>
        </>
      }
      meta={
        <>
          {override.document ? (
            <span className={tagClass}>
              <FileText className="size-3.5" aria-hidden />
              {T.document}
            </span>
          ) : (
            <span className={tagClass}>
              <span aria-hidden className="size-2 rounded-full bg-danger" />
              {T.blockerRule}
            </span>
          )}
          <span className="font-medium">{overrideTarget(override)}</span>
        </>
      }
      rows={[
        [T.feedback, override.feedbackBody],
        [T.conflict, override.explanation],
        [T.justification, override.justification],
      ]}
      footer={T.requestedBy(
        override.requestedBy.name,
        formatDate(override.createdAt),
        formatTime(override.createdAt),
      )}
    />
  );
}

function ScopeChangeItem({
  change,
  onDecide,
}: {
  change: ScopeChange;
  onDecide: (pending: Pending) => void;
}) {
  const subject = `${change.issueKey} · ${change.affectedAcceptanceCriteria.join(", ")}`;
  const decide = (decision: ApprovalDecision) => onDecide({ decision, id: change.id, subject });
  return (
    <Item
      issueKey={change.issueKey}
      checkpoint={change.checkpoint}
      actions={
        <>
          <Button
            size="sm"
            aria-label={`Aprovar mudança de ${change.issueKey}`}
            onClick={() => decide("scope.approved")}
          >
            {APPROVAL_DECISIONS["scope.approved"].action}
          </Button>
          <Button
            size="sm"
            variant="outline"
            aria-label={`Manter escopo de ${change.issueKey}`}
            onClick={() => decide("scope.rejected")}
          >
            {APPROVAL_DECISIONS["scope.rejected"].action}
          </Button>
        </>
      }
      meta={
        <>
          <span className="text-muted-foreground">{T.affectedCriteria}</span>
          {change.affectedAcceptanceCriteria.map((code) => (
            <span key={code} className={tagClass}>
              {code}
            </span>
          ))}
        </>
      }
      rows={[
        [T.feedback, change.feedbackBody],
        [T.whatChanges, change.explanation],
      ]}
      footer={T.receivedAt(formatDate(change.createdAt), formatTime(change.createdAt))}
    />
  );
}

/**
 * Confirma a decisão, com a nota opcional. O erro da API (quem pediu, já decidido, fora do checkpoint) aparece
 * dentro do diálogo: com ele aberto, o resto da página fica oculto para leitores de tela. No sucesso o diálogo
 * fecha e o aviso sai pelo toast da tela.
 */
function DecisionDialog({
  pending,
  onClose,
  onDone,
}: {
  pending: Pending | null;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const noteId = useId();
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, startTransition] = useTransition();
  const texts = pending ? APPROVAL_DECISIONS[pending.decision] : null;

  const close = () => {
    setNote("");
    setError(null);
    onClose();
  };
  const confirm = () => {
    if (!pending || !texts) return;
    setError(null);
    startTransition(async () => {
      const result =
        pending.decision === "override.approved" || pending.decision === "override.denied"
          ? await decideOverrideAction(
              pending.id,
              pending.decision === "override.approved" ? "approved" : "denied",
              note,
            )
          : await decideScopeChangeAction(
              pending.id,
              pending.decision === "scope.approved" ? "approved" : "rejected",
              note,
            );
      if (!result.ok) {
        setError(result.message);
        return;
      }
      setNote("");
      onDone(texts.done);
    });
  };

  return (
    <Dialog open={pending !== null} onOpenChange={(open) => !open && close()}>
      <DialogContent title={texts?.title ?? ""}>
        <div className="px-5 pt-3 text-sm">
          {error && <Alert>{error}</Alert>}
          <p className="mb-2 font-semibold">{pending?.subject}</p>
          <p className="mb-4">{texts?.explanation}</p>
          <label htmlFor={noteId} className="mb-1.5 block text-sm font-medium">
            {T.note}
          </label>
          <textarea
            id={noteId}
            value={note}
            maxLength={NOTE_MAX}
            rows={3}
            aria-describedby={`${noteId}-help`}
            onChange={(event) => setNote(event.target.value)}
            className={textareaClass}
          />
          <span id={`${noteId}-help`} className="mt-1.5 block text-xs text-muted-foreground">
            {T.noteHelp}
          </span>
        </div>
        <div className="flex justify-end gap-2 px-5 py-5">
          <DialogClose asChild>
            <Button variant="outline">{T.cancel}</Button>
          </DialogClose>
          <Button
            variant={texts?.destructive ? "destructive" : "default"}
            disabled={busy}
            onClick={confirm}
          >
            {texts?.action}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
