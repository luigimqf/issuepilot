"use client";

import {
  AUDIT_MESSAGES,
  auditActorLabel,
  auditEventLabel,
  type AuditActor,
  type AuditEventDetail,
  type DomainEvent,
} from "@issue-pilot/contracts";
import { ArrowDownUp, History } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, type FormEvent, type ReactNode } from "react";
import { buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Alert, inputClass } from "@/components/ui/form";
import { cn } from "@/lib/cn";
import { formatDateTimeSeconds } from "@/lib/dates";
import {
  AGENT_OPTIONS,
  AUDIT_TEXTS,
  auditHref,
  citedRuleText,
  DEFAULT_FILTERS,
  eventCount,
  isDefaultFilter,
  orderText,
  orderToggle,
  pageText,
  personLabel,
  parseFilters,
  stateChangeText,
  totalPages,
  type AuditFilters,
} from "./audit-options";
import { EventDetail } from "./event-detail";
import { EventTypeFilter } from "./event-type-filter";

const M = AUDIT_MESSAGES;
const T = AUDIT_TEXTS;
const linkClass = "text-primary underline underline-offset-2";

interface Props {
  filters: AuditFilters;
  projects: Array<{ id: string; name: string }>;
  /** Pessoas do filtro "Pessoa ou agente". */
  people: AuditActor[];
  /** Nulo: a carga falhou. */
  events: DomainEvent[] | null;
  total: number;
  detail: AuditEventDetail | null;
  detailFailed: boolean;
}

/** Tela Auditoria (RF-025; mockup design/telas/auditoria.html). Só leitura: filtros, links e o detalhe. */
export function AuditScreen({
  filters,
  projects,
  people,
  events,
  total,
  detail,
  detailFailed,
}: Props) {
  const router = useRouter();
  const orderId = useId();
  const order = orderToggle(filters);
  const closedHref = auditHref({ ...filters, eventId: null });
  const projectName = (id: string | null) =>
    projects.find((project) => project.id === id)?.name ?? null;

  // O formulário é um GET comum (funciona sem script); com script, o endereço só leva os filtros preenchidos.
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
    router.push(auditHref({ ...parseFilters(form), page: 1, eventId: null }));
  };

  return (
    <>
      <div className="mb-5">
        <h1 className="text-xl font-semibold">{M.title}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{T.help}</p>
      </div>

      {events === null ? (
        <Alert>{M.loadFailed}</Alert>
      ) : (
        <>
          <form
            method="get"
            action="/auditoria"
            aria-label="Filtros"
            onSubmit={onSubmit}
            // Filtro novo pelo endereço (voltar do navegador, "Limpar filtros"): os campos recomeçam.
            key={auditHref({ ...filters, page: 1, eventId: null })}
            className="mb-3 flex flex-wrap items-end gap-3"
          >
            <Filter label={M.filters.issue}>
              {(id) => (
                <input
                  id={id}
                  name="tarefa"
                  type="text"
                  defaultValue={filters.issueKey ?? ""}
                  placeholder="PAG-42"
                  autoComplete="off"
                  className={cn(inputClass, "sm:w-32")}
                />
              )}
            </Filter>
            <Filter label={M.filters.project}>
              {(id) => (
                <select
                  id={id}
                  name="projeto"
                  defaultValue={filters.projectId ?? ""}
                  className={cn(inputClass, "sm:w-auto sm:min-w-36")}
                >
                  <option value="">{T.all}</option>
                  {projects.map((project) => (
                    <option key={project.id} value={project.id}>
                      {project.name}
                    </option>
                  ))}
                </select>
              )}
            </Filter>
            <Filter label={M.filters.actor}>
              {(id) => (
                <select
                  id={id}
                  name="ator"
                  defaultValue={filters.actor ?? ""}
                  className={cn(inputClass, "sm:w-auto sm:min-w-40")}
                >
                  <option value="">{T.all}</option>
                  {people.length > 0 && (
                    <optgroup label={T.people}>
                      {people.map((person) => (
                        <option key={person.id} value={person.id}>
                          {personLabel(person)}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  <optgroup label={T.agents}>
                    {AGENT_OPTIONS.map((agent) => (
                      <option key={agent} value={agent}>
                        {agent}
                      </option>
                    ))}
                  </optgroup>
                </select>
              )}
            </Filter>
            <EventTypeFilter name="tipo" initial={filters.eventType} />
            <fieldset className="flex min-w-0 flex-col gap-1">
              <legend className="mb-1 text-xs font-medium text-muted-foreground">
                {M.filters.period}
              </legend>
              <div className="flex flex-wrap items-center gap-2">
                <DayInput label={T.from} name="de" value={filters.from} />
                <DayInput label={T.to} name="ate" value={filters.to} />
              </div>
            </fieldset>
            {/* A ordem é um link (a tela não tem ação); o campo escondido a mantém quando o filtro muda. */}
            {filters.order && <input type="hidden" name="ordem" value={filters.order} />}
            <div className="flex min-w-0 flex-col gap-1">
              <span id={orderId} className="text-xs font-medium text-muted-foreground">
                {T.order.label}
              </span>
              <Link
                href={order.href}
                title={T.order.toggle}
                aria-describedby={orderId}
                className={cn(buttonVariants({ variant: "outline" }), "gap-1.5 whitespace-nowrap")}
              >
                <ArrowDownUp className="size-4" aria-hidden />
                {order.label}
              </Link>
            </div>
            <button type="submit" className={buttonVariants()}>
              {T.filter}
            </button>
            {!isDefaultFilter(filters) && (
              <Link
                href={auditHref(DEFAULT_FILTERS)}
                className={cn(linkClass, "self-end pb-2 text-sm")}
              >
                {T.clear}
              </Link>
            )}
          </form>

          {total === 0 ? (
            <div className="rounded-lg border border-border px-4 py-10 text-center text-sm">
              <History className="mx-auto mb-2 size-7 text-muted-foreground" aria-hidden />
              {M.empty}
            </div>
          ) : (
            <>
              <p className="mb-2 flex flex-wrap justify-between gap-x-4 text-xs text-muted-foreground">
                <span>{eventCount(total)}</span>
                <span>{orderText(filters)}</span>
              </p>
              <div className="mb-4 overflow-x-auto rounded-lg border border-border">
                <table className="w-full border-collapse text-sm">
                  <thead>
                    <tr className="text-left text-xs text-muted-foreground">
                      {[...Object.values(M.columns), T.details].map((column) => (
                        <th key={column} scope="col" className="px-4 py-2.5 font-medium">
                          {column}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {events.map((event) => (
                      <EventRow key={event.id} event={event} filters={filters} />
                    ))}
                  </tbody>
                </table>
              </div>
              <nav
                aria-label="Paginação"
                className="flex items-center justify-between gap-4 text-sm"
              >
                <span className="text-muted-foreground">{pageText(filters.page, total)}</span>
                <span className="flex gap-1">
                  <PageLink
                    href={
                      filters.page > 1
                        ? auditHref({ ...filters, page: filters.page - 1, eventId: null })
                        : null
                    }
                  >
                    {T.previous}
                  </PageLink>
                  <PageLink
                    href={
                      filters.page < totalPages(total)
                        ? auditHref({ ...filters, page: filters.page + 1, eventId: null })
                        : null
                    }
                  >
                    {T.next}
                  </PageLink>
                </span>
              </nav>
            </>
          )}
        </>
      )}

      <Dialog
        open={detail !== null || detailFailed}
        // Esc ou clique fora: o endereço perde o `evento` e a lista continua onde estava.
        onOpenChange={(open) => {
          if (!open) router.push(closedHref, { scroll: false });
        }}
      >
        <DialogContent
          title={T.detail.title}
          description={
            detail
              ? `${auditEventLabel(detail.eventType)} · ${formatDateTimeSeconds(detail.occurredAt)}`
              : undefined
          }
          className="flex max-h-[calc(100vh-3rem)] w-[min(720px,calc(100%-2rem))] flex-col"
        >
          {/* O painel só rola: o foco inicial cai nele para o teclado alcançar o conteúdo. */}
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4" tabIndex={0}>
            {detail ? (
              <EventDetail event={detail} projectName={projectName(detail.projectId)} />
            ) : (
              <Alert>{T.detail.loadFailed}</Alert>
            )}
          </div>
          <div className="flex justify-end border-t border-border px-5 py-3">
            <Link
              href={closedHref}
              scroll={false}
              className={buttonVariants({ variant: "outline", size: "sm" })}
            >
              {T.detail.close}
            </Link>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

function Filter({ label, children }: { label: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1 sm:flex-none">
      <label htmlFor={id} className="text-xs font-medium text-muted-foreground">
        {label}
      </label>
      {children(id)}
    </div>
  );
}

function DayInput({ label, name, value }: { label: string; name: string; value: string | null }) {
  return (
    <label className="flex items-center gap-1.5 text-xs">
      {label}
      <input
        type="date"
        name={name}
        defaultValue={value ?? ""}
        className={cn(inputClass, "w-auto")}
      />
    </label>
  );
}

/** Link de página; na primeira e na última, o texto fica sem link. */
function PageLink({ href, children }: { href: string | null; children: ReactNode }) {
  const className = buttonVariants({ variant: "outline", size: "sm" });
  return href ? (
    <Link href={href} className={className}>
      {children}
    </Link>
  ) : (
    // Sem opacidade: texto esmaecido não passa no contraste.
    <span className={cn(className, "border-dashed hover:bg-background")}>{children}</span>
  );
}

const Dash = () => <span className="text-muted-foreground">{M.noValue}</span>;

function EventRow({ event, filters }: { event: DomainEvent; filters: AuditFilters }) {
  const label = auditEventLabel(event.eventType);
  const when = formatDateTimeSeconds(event.occurredAt);
  const state = stateChangeText(event);
  const rule = citedRuleText(event.citedRules);
  return (
    <tr className="border-t border-border align-top">
      <td className="px-4 py-2.5 whitespace-nowrap">{when}</td>
      <td className="px-4 py-2.5">{auditActorLabel(event)}</td>
      <td className="px-4 py-2.5">
        {label}
        {state && <span className="block font-mono text-xs text-muted-foreground">{state}</span>}
      </td>
      <td className="px-4 py-2.5 font-mono text-xs whitespace-nowrap">
        {event.issueKey ? (
          <Link
            href={auditHref({ ...DEFAULT_FILTERS, issueKey: event.issueKey })}
            title={`Filtrar por ${event.issueKey}`}
            className={linkClass}
          >
            {event.issueKey}
          </Link>
        ) : (
          <Dash />
        )}
      </td>
      <td className="px-4 py-2.5 font-mono text-xs">
        {event.specVersion !== null ? `v${event.specVersion}` : <Dash />}
      </td>
      <td className="px-4 py-2.5">
        {rule ? (
          <>
            {rule.first}
            {rule.more > 0 && (
              <span className="ml-1.5 rounded-full border border-border px-1.5 text-xs">
                +{rule.more}
              </span>
            )}
          </>
        ) : (
          <Dash />
        )}
      </td>
      <td className="px-4 py-2.5 whitespace-nowrap">
        <Link
          href={auditHref({ ...filters, eventId: event.id })}
          scroll={false}
          aria-label={`${T.open} de ${label}, ${when}`}
          className={linkClass}
        >
          {T.open}
        </Link>
      </td>
    </tr>
  );
}
