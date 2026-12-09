"use client";

import {
  HEALTH_GROUP_LABELS,
  HEALTH_STATUS_LABELS,
  type HealthCheck,
  type HealthStatus,
} from "@issue-pilot/contracts";
import { AlertCircle, Check, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId } from "react";
import { buttonVariants } from "@/components/ui/button";
import { Alert, inputClass } from "@/components/ui/form";
import { cn } from "@/lib/cn";
import {
  groupChecks,
  HEALTH_TEXTS,
  healthHref,
  resolveHref,
  summarize,
  TENANT_SCOPE,
} from "./health-options";

// Verde e âmbar não têm contraste para texto pequeno: a cor do status fica no ícone e na borda, e o texto
// segue na cor normal (como os selos de Projetos e os avisos de Integrações).
const STATUS_STYLE: Record<HealthStatus, { icon: typeof Check; color: string; border: string }> = {
  ok: { icon: Check, color: "text-success", border: "border-success" },
  warning: { icon: TriangleAlert, color: "text-warning", border: "border-warning" },
  missing: { icon: AlertCircle, color: "text-danger", border: "border-danger" },
};

const LEFT_BORDER: Record<HealthStatus, string> = {
  ok: "border-l-success",
  warning: "border-l-warning",
  missing: "border-l-danger",
};

const sealClass = "inline-flex items-center gap-1.5 rounded-full border px-2 text-xs font-medium";

interface Props {
  projects: ReadonlyArray<{ id: string; name: string }>;
  /** Projeto escolhido; nulo = só a empresa. */
  projectId: string | null;
  /** Nulo quando o relatório não pôde ser carregado. */
  checks: HealthCheck[] | null;
}

/** Tela Saúde da configuração (RF-012; mockup design/telas/saude-da-configuracao.html). */
export function HealthScreen({ projects, projectId, checks }: Props) {
  const router = useRouter();
  const selectId = useId();

  return (
    <div>
      <div className="mb-2 flex flex-col items-stretch gap-4 sm:flex-row sm:items-start sm:justify-between">
        <h1 className="text-xl font-semibold">{HEALTH_TEXTS.title}</h1>
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <label htmlFor={selectId} className="font-medium">
            {HEALTH_TEXTS.selector}
          </label>
          <select
            id={selectId}
            value={projectId ?? ""}
            onChange={(e) => router.push(healthHref(e.target.value || null))}
            className={cn(inputClass, "w-auto min-w-56")}
          >
            <option value="">{TENANT_SCOPE}</option>
            {projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
        </div>
      </div>
      <p className="mb-5 text-sm text-muted-foreground">{HEALTH_TEXTS.lead}</p>

      {checks === null ? (
        <Alert>{HEALTH_TEXTS.loadError}</Alert>
      ) : (
        <Report checks={checks} projectId={projectId} />
      )}
    </div>
  );
}

function Report({ checks, projectId }: { checks: HealthCheck[]; projectId: string | null }) {
  const summary = summarize(checks, projectId);
  const SummaryIcon = STATUS_STYLE[summary.tone].icon;
  const noRepositories = projectId !== null && !checks.some((check) => check.repositoryId);

  return (
    <>
      <div
        role="status"
        className={cn(
          "mb-5 flex items-start gap-2 rounded-md border border-l-4 border-border px-4 py-3 text-sm",
          LEFT_BORDER[summary.tone],
        )}
      >
        <SummaryIcon
          className={cn("mt-0.5 size-4 shrink-0", STATUS_STYLE[summary.tone].color)}
          aria-hidden
        />
        <div>{summary.text}</div>
      </div>

      {noRepositories && (
        <div className="mb-6 rounded-lg border border-border px-4 py-6 text-center text-sm">
          {HEALTH_TEXTS.noRepositories}
        </div>
      )}

      {groupChecks(checks).map(({ group, status, checks: items }) => {
        const GroupIcon = STATUS_STYLE[status].icon;
        return (
          <section
            key={group}
            aria-label={HEALTH_GROUP_LABELS[group]}
            className="mb-6 rounded-lg border border-border"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3.5">
              <h2 className="text-[15px] font-semibold">{HEALTH_GROUP_LABELS[group]}</h2>
              <span className={cn(sealClass, STATUS_STYLE[status].border)}>
                <GroupIcon
                  className={cn("size-3 shrink-0", STATUS_STYLE[status].color)}
                  aria-hidden
                />
                {HEALTH_STATUS_LABELS[status]}
              </span>
            </div>
            <ul>
              {items.map((check) => (
                <CheckItem key={`${check.key}:${check.repositoryId ?? ""}`} check={check} />
              ))}
            </ul>
          </section>
        );
      })}
    </>
  );
}

function CheckItem({ check }: { check: HealthCheck }) {
  const style = STATUS_STYLE[check.status];
  const Icon = style.icon;
  const pending = check.status !== "ok";
  const href = pending ? resolveHref(check.resolveUrl) : null;
  const subject = check.repositoryFullName
    ? `${check.title} de ${check.repositoryFullName}`
    : check.title;

  return (
    <li
      data-health-check={check.key}
      className="flex items-start gap-3 border-b border-border px-4 py-3 text-sm last:border-b-0"
    >
      <Icon className={cn("mt-0.5 size-4 shrink-0", style.color)} aria-hidden />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2 font-medium">
          <span>
            <span className="sr-only">{`${HEALTH_STATUS_LABELS[check.status]}: `}</span>
            {check.title}
          </span>
          {check.repositoryFullName && (
            <span className="rounded-md border border-border px-1.5 font-mono text-xs font-normal">
              {check.repositoryFullName}
            </span>
          )}
          {pending && check.blocking && (
            <span className={cn(sealClass, "border-danger")}>{HEALTH_TEXTS.blockingTag}</span>
          )}
        </div>
        {pending && (
          <>
            <p className="mt-1">{check.message}</p>
            {check.nextStep && <p className="mt-1 text-muted-foreground">{check.nextStep}</p>}
          </>
        )}
      </div>
      {href && (
        <Link
          href={href}
          aria-label={`${HEALTH_TEXTS.resolve} ${subject}`}
          className={buttonVariants({ variant: "outline", size: "sm" })}
        >
          {HEALTH_TEXTS.resolve}
        </Link>
      )}
    </li>
  );
}
