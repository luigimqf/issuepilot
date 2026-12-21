import {
  AUDIT_MESSAGES,
  auditActorLabel,
  auditEventLabel,
  RULE_SEVERITY_LABELS,
  type AuditEventDetail,
  type RuleSeverity,
} from "@issue-pilot/contracts";
import type { ReactNode } from "react";
import { cn } from "@/lib/cn";
import { formatDateTimeSeconds } from "@/lib/dates";
import {
  AUDIT_TEXTS,
  CHECKPOINT_LABELS,
  FEEDBACK_OUTCOME_LABELS,
  GATE_RESULT_LABELS,
  OVERRIDE_STATUS_LABELS,
  payloadEntries,
  SCOPE_CHANGE_STATUS_LABELS,
  stateChangeText,
} from "./audit-options";

const D = AUDIT_TEXTS.detail;
const linkClass = "text-primary underline underline-offset-2";

/** Lista de rótulo e valor. Linha sem valor não aparece. */
function Fields({ children }: { children: ReactNode }) {
  return <dl className="grid grid-cols-[9.5rem_1fr] gap-x-4 gap-y-2 text-sm">{children}</dl>;
}

function Field({
  name,
  mono = false,
  technical = false,
  children,
}: {
  name: string;
  mono?: boolean;
  /** Nome técnico do campo (sem nome em português). */
  technical?: boolean;
  children: ReactNode;
}) {
  return (
    <>
      <dt className={cn("text-muted-foreground", technical && "font-mono text-xs")}>{name}</dt>
      <dd className={cn("min-w-0 [overflow-wrap:anywhere]", mono && "font-mono text-xs")}>
        {children}
      </dd>
    </>
  );
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-5 border-t border-border pt-4">
      <h3 className="mb-2.5 text-sm font-semibold">{title}</h3>
      {children}
    </section>
  );
}

/** Texto escrito por uma pessoa ou por um agente: citado como veio. */
const Quote = ({ children }: { children: ReactNode }) => (
  <p className="border-l-2 border-border pl-3 whitespace-pre-wrap">{children}</p>
);

// A cor fica no ponto; o texto, na cor normal (contraste).
const SEVERITY_DOT: Record<RuleSeverity, string> = {
  blocker: "bg-danger",
  warning: "bg-warning",
  info: "bg-primary",
};

function Cited({
  severity,
  title,
  children,
}: {
  severity: RuleSeverity;
  title: string;
  children: ReactNode;
}) {
  return (
    <li className="rounded-md border border-border px-3 py-2.5 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-1.5 rounded-full border border-border px-2 py-0.5 text-xs">
          <span className={cn("size-1.5 rounded-full", SEVERITY_DOT[severity])} aria-hidden />
          {RULE_SEVERITY_LABELS[severity]}
        </span>
        <span className="font-medium [overflow-wrap:anywhere]">{title}</span>
      </div>
      <div className="mt-1.5 [overflow-wrap:anywhere]">{children}</div>
    </li>
  );
}

const versioned = (title: string | null, version: number | null) =>
  `${title ?? AUDIT_MESSAGES.noValue} (v${version ?? "?"})`;

/** Corpo do painel "Detalhe do evento" (mockup design/telas/auditoria.html). Só leitura. */
export function EventDetail({
  event,
  projectName,
}: {
  event: AuditEventDetail;
  projectName: string | null;
}) {
  const { feedback, override, scopeChange, gateRun } = event;
  const state = stateChangeText(event);
  const payload = payloadEntries(event.payload, event.people);
  const decided = (by: { name: string } | null, at: string | null) =>
    by ? (at ? `${by.name}, em ${formatDateTimeSeconds(at)}` : by.name) : null;
  const overrideDecided = override && decided(override.decidedBy, override.decidedAt);
  const scopeDecided = scopeChange && decided(scopeChange.decidedBy, scopeChange.decidedAt);

  return (
    <>
      <Fields>
        <Field name={D.event.event}>{auditEventLabel(event.eventType)}</Field>
        <Field name={D.event.occurredAt}>{formatDateTimeSeconds(event.occurredAt)}</Field>
        <Field name={D.event.actor}>{auditActorLabel(event)}</Field>
        {(event.issue || event.issueKey) && (
          <Field name={D.event.issue}>
            <span className="font-mono text-xs">{event.issue?.key ?? event.issueKey}</span>
            {event.issue && (
              <>
                {" · "}
                <a
                  href={event.issue.externalUrl}
                  target="_blank"
                  rel="noreferrer"
                  className={linkClass}
                >
                  {D.openIssue}
                </a>
              </>
            )}
          </Field>
        )}
        {projectName && <Field name={D.event.project}>{projectName}</Field>}
        {event.specVersion !== null && (
          <Field name={D.event.specVersion} mono>
            v{event.specVersion}
          </Field>
        )}
        {state && (
          <Field name={D.event.state} mono>
            {state}
          </Field>
        )}
      </Fields>

      {feedback && (
        <Block title={D.feedbackTitle}>
          <Fields>
            <Field name={D.feedback.body}>
              <Quote>{feedback.body}</Quote>
            </Field>
            <Field name={D.feedback.checkpoint}>{CHECKPOINT_LABELS[feedback.checkpoint]}</Field>
            <Field name={D.feedback.outcome}>{FEEDBACK_OUTCOME_LABELS[feedback.outcome]}</Field>
            {feedback.reviewUrl && (
              <Field name={D.feedback.review}>
                <a href={feedback.reviewUrl} target="_blank" rel="noreferrer" className={linkClass}>
                  {D.openReview}
                </a>
              </Field>
            )}
          </Fields>
        </Block>
      )}

      {feedback && feedback.conflicts.length > 0 && (
        <Block title={D.conflictsTitle}>
          <ul className="flex flex-col gap-2">
            {feedback.conflicts.map((conflict, index) => (
              <Cited
                key={index}
                severity={conflict.severity}
                title={
                  conflict.document
                    ? versioned(conflict.document.title, conflict.document.version)
                    : versioned(conflict.ruleTitle, conflict.ruleVersion)
                }
              >
                {conflict.explanation}
              </Cited>
            ))}
          </ul>
        </Block>
      )}

      {override && (
        <Block title={D.overrideTitle}>
          <Fields>
            <Field name={D.override.status}>{OVERRIDE_STATUS_LABELS[override.status]}</Field>
            <Field name={D.override.conflict}>{override.explanation}</Field>
            <Field name={D.override.requestedBy}>{override.requestedBy.name}</Field>
            <Field name={D.override.justification}>
              <Quote>{override.justification}</Quote>
            </Field>
            {overrideDecided && <Field name={D.override.decidedBy}>{overrideDecided}</Field>}
            {override.note && (
              <Field name={D.override.note}>
                <Quote>{override.note}</Quote>
              </Field>
            )}
          </Fields>
        </Block>
      )}

      {scopeChange && (
        <Block title={D.scopeChangeTitle}>
          <Fields>
            <Field name={D.scopeChange.status}>
              {SCOPE_CHANGE_STATUS_LABELS[scopeChange.status]}
            </Field>
            {scopeChange.affectedAcceptanceCriteria.length > 0 && (
              <Field name={D.scopeChange.criteria}>
                {scopeChange.affectedAcceptanceCriteria.join(", ")}
              </Field>
            )}
            {scopeDecided && <Field name={D.scopeChange.decidedBy}>{scopeDecided}</Field>}
            {scopeChange.note && (
              <Field name={D.scopeChange.note}>
                <Quote>{scopeChange.note}</Quote>
              </Field>
            )}
          </Fields>
        </Block>
      )}

      {gateRun && (
        <Block title={D.gateTitle}>
          <Fields>
            <Field name={D.gate.agent} mono>
              {gateRun.agent.replaceAll("_", "-")}
            </Field>
            <Field name={D.gate.result}>{GATE_RESULT_LABELS[gateRun.result]}</Field>
            <Field name={D.gate.round}>
              {D.cycleAndIteration(gateRun.cycle, gateRun.iteration)}
            </Field>
            <Field name={D.gate.commit} mono>
              {gateRun.commitSha.slice(0, 7)}
            </Field>
            <Field name={D.gate.summary}>
              <Quote>{gateRun.summary}</Quote>
            </Field>
            {gateRun.findings.length > 0 && (
              <Field name={D.gate.findings}>
                <ul className="flex flex-col gap-1.5">
                  {gateRun.findings.map((finding, index) => (
                    <li key={index}>
                      {finding.acceptanceCriterion && (
                        <span className="mr-1.5 font-mono text-xs">
                          {finding.acceptanceCriterion}
                        </span>
                      )}
                      {finding.message}
                      {finding.file && (
                        <span className="ml-1.5 font-mono text-xs text-muted-foreground">
                          {finding.line ? `${finding.file}:${finding.line}` : finding.file}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              </Field>
            )}
          </Fields>
        </Block>
      )}

      {event.rules.length > 0 && (
        <Block title={D.rulesTitle}>
          <ul className="flex flex-col gap-2">
            {event.rules.map((rule) => (
              <Cited
                key={rule.ruleVersionId}
                severity={rule.severity}
                title={versioned(rule.title, rule.version)}
              >
                <p className="text-xs text-muted-foreground">{D.ruleText}</p>
                <p className="whitespace-pre-wrap">{rule.description}</p>
              </Cited>
            ))}
          </ul>
        </Block>
      )}

      {payload.length > 0 && (
        <Block title={D.payloadTitle}>
          <Fields>
            {payload.map((entry, index) => (
              <Field key={index} name={entry.name} technical={entry.technical} mono>
                {entry.value}
              </Field>
            ))}
          </Fields>
        </Block>
      )}
    </>
  );
}
