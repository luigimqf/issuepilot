"use client";

import {
  RULE_CATEGORIES,
  RULE_CATEGORY_LABELS,
  RULE_LIMITS,
  RULE_MESSAGES,
  RULE_SEVERITIES,
  RULE_SEVERITY_LABELS,
  type Rule,
  type RuleCategory,
  type RuleSeverity,
  type RuleVersion,
  type ScopeType,
} from "@issue-pilot/contracts";
import { FileText, History, Plus, Scale, TriangleAlert } from "lucide-react";
import { useRouter } from "next/navigation";
import {
  useEffect,
  useId,
  useRef,
  useState,
  useTransition,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { Alert, FieldError, inputClass, Notice, textareaClass } from "@/components/ui/form";
import { ToastProvider, useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import {
  createRuleAction,
  decideRuleAction,
  listProjectRepositoriesAction,
  listRuleVersionsAction,
  updateRuleAction,
} from "./actions";
import {
  DEFAULT_FILTERS,
  isDefaultFilter,
  PAGE_SIZE,
  restrictedNotice,
  RULE_TEXTS,
  rulesHref,
  scopeLabel,
  STATUS_FILTERS,
  type RuleFilters,
  type StatusFilter,
} from "./rule-options";

// Textos da spec (specs/features/005-regras/spec.md › Textos da interface) e do mockup aprovado
// (design/telas/regras.html).

const DATE_FORMAT = new Intl.DateTimeFormat("pt-BR", {
  timeZone: "America/Sao_Paulo",
  dateStyle: "short",
});
const TIME_FORMAT = new Intl.DateTimeFormat("pt-BR", {
  timeZone: "America/Sao_Paulo",
  timeStyle: "short",
});
const formatDate = (iso: string) => DATE_FORMAT.format(new Date(iso));
const formatDateTime = (iso: string) => `${formatDate(iso)} ${TIME_FORMAT.format(new Date(iso))}`;

const STATE_LABELS = {
  archived: "Arquivada",
  rejected: "Recusada",
  suggested: "Sugerida",
} as const;

// A cor da severidade fica só no ponto; o texto segue na cor normal (contraste em texto pequeno).
const SEVERITY_DOTS: Record<RuleSeverity, string> = {
  blocker: "bg-danger",
  warning: "bg-warning",
  info: "bg-muted-foreground",
};

export interface ScopeProject {
  id: string;
  name: string;
}

interface Props {
  filters: RuleFilters;
  /** A página pedida: as regras da aba Regras (com os filtros) ou a fila de sugeridas. */
  rules: Rule[];
  total: number;
  suggestedCount: number;
  /** Não há regra em status nenhum (fora as sugeridas). */
  noRules: boolean;
  /** Regras desta página em que o usuário tem `rules.manage` no escopo gravado. */
  manageableRuleIds: string[];
  canManageTenant: boolean;
  managedProjectNames: string[];
  /** Projetos ativos em que o usuário pode criar regras. */
  projects: ScopeProject[];
}

export function RulesScreen(props: Props) {
  return (
    <ToastProvider>
      <Screen {...props} />
    </ToastProvider>
  );
}

type Editor = { mode: "new" } | { mode: "edit"; rule: Rule } | null;
type Confirm = { action: "archive" | "reject"; rule: Rule } | null;

function Screen({
  filters,
  rules,
  total,
  suggestedCount,
  noRules,
  manageableRuleIds,
  canManageTenant,
  managedProjectNames,
  projects,
}: Props) {
  const toast = useToast();
  const router = useRouter();
  const id = useId();
  const [error, setError] = useState<string | null>(null);
  const [editor, setEditor] = useState<Editor>(null);
  const [history, setHistory] = useState<Rule | null>(null);
  const [confirm, setConfirm] = useState<Confirm>(null);
  const [pending, startTransition] = useTransition();

  const canCreate = canManageTenant || projects.length > 0;
  const managesSomething = canManageTenant || managedProjectNames.length > 0;
  const canManage = (rule: Rule) => manageableRuleIds.includes(rule.id);
  // O alerta de uma ação que falhou não acompanha a navegação para outra página, filtro ou aba.
  const navigate = (href: string) => {
    setError(null);
    router.push(href);
  };
  const go = (next: Partial<RuleFilters>) => navigate(rulesHref({ ...filters, page: 1, ...next }));
  const suggestedTab = filters.tab === "sugeridas";
  const tabs = [
    ["regras", "Regras"],
    ["sugeridas", RULE_MESSAGES.suggestedTab(suggestedCount)],
  ] as const;
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  /** Abas (WAI-ARIA): setas e Home/End levam o foco à outra aba e a abrem. */
  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const last = tabs.length - 1;
    const next =
      event.key === "ArrowRight"
        ? index === last
          ? 0
          : index + 1
        : event.key === "ArrowLeft"
          ? index === 0
            ? last
            : index - 1
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? last
              : null;
    if (next === null) return;
    event.preventDefault();
    tabRefs.current[next]?.focus();
    if (tabs[next]![0] !== filters.tab)
      navigate(rulesHref({ ...DEFAULT_FILTERS, tab: tabs[next]![0] }));
  };

  const decide = (rule: Rule, action: "approve" | "reject" | "archive") =>
    startTransition(async () => {
      const result = await decideRuleAction(rule.id, action);
      setConfirm(null);
      setError(result.ok ? null : result.message);
      if (result.ok) {
        toast(
          {
            approve: RULE_TEXTS.approved,
            reject: RULE_TEXTS.rejected,
            archive: RULE_TEXTS.archived,
          }[action],
        );
      }
    });

  const from = (filters.page - 1) * PAGE_SIZE + 1;
  const pager = total > 0 && (
    <div className="flex items-center justify-between gap-4 text-sm">
      <span className="text-muted-foreground">
        Mostrando {from}–{from + rules.length - 1} de {total}
      </span>
      <div className="flex gap-1">
        <Button
          size="sm"
          variant="outline"
          disabled={filters.page <= 1}
          onClick={() => go({ page: filters.page - 1 })}
        >
          Anterior
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={from + rules.length - 1 >= total}
          onClick={() => go({ page: filters.page + 1 })}
        >
          Próxima
        </Button>
      </div>
    </div>
  );

  return (
    <div>
      <div className="mb-5 flex flex-col items-stretch gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold">Regras</h1>
          <p className="mt-1 text-sm text-muted-foreground">{RULE_TEXTS.help}</p>
        </div>
        {canCreate && (
          <Button onClick={() => setEditor({ mode: "new" })}>
            <Plus aria-hidden />
            Nova regra
          </Button>
        )}
      </div>

      {error && <Alert>{error}</Alert>}
      {!managesSomething && <Notice>{RULE_TEXTS.readOnly}</Notice>}
      {!canManageTenant && managedProjectNames.length > 0 && (
        <Notice>{restrictedNotice(managedProjectNames)}</Notice>
      )}

      <div role="tablist" aria-label="Regras" className="mb-4 flex gap-1 border-b border-border">
        {tabs.map(([tab, label], index) => {
          const selected = filters.tab === tab;
          return (
            <button
              key={tab}
              ref={(element) => {
                tabRefs.current[index] = element;
              }}
              type="button"
              role="tab"
              id={`${id}-tab-${tab}`}
              aria-selected={selected}
              aria-controls={selected ? `${id}-panel` : undefined}
              tabIndex={selected ? 0 : -1}
              onKeyDown={(event) => onTabKeyDown(event, index)}
              onClick={() => navigate(rulesHref({ ...DEFAULT_FILTERS, tab }))}
              className={cn(
                "-mb-px border-b-2 border-transparent px-3 py-2 text-sm font-medium text-muted-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
                selected && "border-primary text-foreground",
              )}
            >
              {label}
            </button>
          );
        })}
      </div>

      <section role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-tab-${filters.tab}`}>
        {suggestedTab ? (
          <>
            <p className="mb-4 text-sm text-muted-foreground">{RULE_TEXTS.suggestedHelp}</p>
            {rules.length === 0 ? (
              <Empty title="Nenhuma regra sugerida no momento.">
                As sugestões aparecem aqui depois que um documento é indexado na Base de
                conhecimento.
              </Empty>
            ) : (
              <ul aria-label="Regras sugeridas pela IA" className={listClass}>
                {rules.map((rule) => (
                  <RuleItem
                    key={rule.id}
                    rule={rule}
                    suggested
                    actions={
                      canManage(rule) && (
                        <>
                          <Button
                            size="sm"
                            disabled={pending}
                            aria-label={`Aprovar ${rule.title}`}
                            onClick={() => decide(rule, "approve")}
                          >
                            Aprovar
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={pending}
                            aria-label={`Recusar ${rule.title}`}
                            onClick={() => setConfirm({ action: "reject", rule })}
                          >
                            Recusar
                          </Button>
                        </>
                      )
                    }
                  />
                ))}
              </ul>
            )}
          </>
        ) : noRules ? (
          <Empty title="Nenhuma regra cadastrada." icon>
            {canCreate &&
              "Crie a primeira regra para que ela passe a valer em specs, feedbacks e merges."}
          </Empty>
        ) : (
          <>
            <div className="mb-4 flex flex-wrap items-end gap-3">
              <Filter
                label="Severidade"
                value={filters.severity ?? ""}
                onChange={(value) => go({ severity: (value || null) as RuleSeverity | null })}
              >
                <option value="">Todas</option>
                {RULE_SEVERITIES.map((severity) => (
                  <option key={severity} value={severity}>
                    {RULE_SEVERITY_LABELS[severity]}
                  </option>
                ))}
              </Filter>
              <Filter
                label="Categoria"
                value={filters.category ?? ""}
                onChange={(value) => go({ category: (value || null) as RuleCategory | null })}
              >
                <option value="">Todas</option>
                {RULE_CATEGORIES.map((category) => (
                  <option key={category} value={category}>
                    {RULE_CATEGORY_LABELS[category]}
                  </option>
                ))}
              </Filter>
              <Filter
                label="Status"
                value={filters.status}
                onChange={(value) => go({ status: value as StatusFilter })}
              >
                {STATUS_FILTERS.map((filter) => (
                  <option key={filter.value} value={filter.value}>
                    {filter.label}
                  </option>
                ))}
              </Filter>
            </div>
            {rules.length === 0 && isDefaultFilter(filters) ? (
              // Filtro padrão sem resultado: há regras, mas em outros status (sem filtro para limpar).
              <Empty title={RULE_TEXTS.noActive} />
            ) : rules.length === 0 ? (
              <Empty title="Nenhuma regra com esses filtros.">
                <Button
                  size="sm"
                  variant="outline"
                  className="mt-2"
                  onClick={() => navigate(rulesHref(DEFAULT_FILTERS))}
                >
                  Limpar filtros
                </Button>
              </Empty>
            ) : (
              <ul aria-label="Regras" className={listClass}>
                {rules.map((rule) => (
                  <RuleItem
                    key={rule.id}
                    rule={rule}
                    actions={
                      <>
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={`Histórico de ${rule.title}`}
                          onClick={() => setHistory(rule)}
                        >
                          <History aria-hidden />
                          Histórico
                        </Button>
                        {rule.status === "active" && canManage(rule) && (
                          <>
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={pending}
                              aria-label={`Editar ${rule.title}`}
                              onClick={() => setEditor({ mode: "edit", rule })}
                            >
                              Editar
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={pending}
                              aria-label={`Arquivar ${rule.title}`}
                              onClick={() => setConfirm({ action: "archive", rule })}
                            >
                              Arquivar
                            </Button>
                          </>
                        )}
                      </>
                    }
                  />
                ))}
              </ul>
            )}
          </>
        )}
        {pager}
      </section>

      <EditorDialog
        state={editor}
        canManageTenant={canManageTenant}
        projects={projects}
        onClose={() => setEditor(null)}
      />
      <HistoryDialog rule={history} onClose={() => setHistory(null)} />
      <ConfirmDialog
        state={confirm}
        pending={pending}
        onClose={() => setConfirm(null)}
        onConfirm={(state) => decide(state.rule, state.action)}
      />
    </div>
  );
}

const listClass = "mb-4 rounded-lg border border-border";
const tagClass =
  "inline-flex items-center gap-1.5 rounded-full border border-border px-2 py-px text-xs whitespace-nowrap";

function Empty({ title, icon, children }: { title: string; icon?: boolean; children?: ReactNode }) {
  return (
    <div className="mb-4 rounded-lg border border-border px-4 py-10 text-center text-sm text-muted-foreground">
      {icon && <Scale className="mx-auto mb-2 size-7" aria-hidden />}
      <div className="font-semibold text-foreground">{title}</div>
      {children && <div>{children}</div>}
    </div>
  );
}

function Filter({
  label,
  value,
  onChange,
  children,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1 sm:flex-none">
      <label htmlFor={id} className="text-xs font-medium text-muted-foreground">
        {label}
      </label>
      <select
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={cn(inputClass, "sm:w-auto sm:min-w-40")}
      >
        {children}
      </select>
    </div>
  );
}

function SeverityTag({ severity }: { severity: RuleSeverity }) {
  return (
    <span className={tagClass}>
      <span className={cn("size-2 rounded-full", SEVERITY_DOTS[severity])} aria-hidden />
      {RULE_SEVERITY_LABELS[severity]}
    </span>
  );
}

function RuleItem({
  rule,
  suggested = false,
  actions,
}: {
  rule: Rule;
  /** Na fila de sugeridas: sem versão nem selo de status, com a origem da sugestão. */
  suggested?: boolean;
  actions: ReactNode;
}) {
  const state = rule.status === "active" ? null : STATE_LABELS[rule.status];
  const fromAi = Boolean(rule.sourceDocumentVersionId);
  return (
    <li className="border-b border-border px-4 py-3.5 last:border-b-0">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className={cn("text-sm font-semibold", state && !suggested && "text-muted-foreground")}>
          {rule.title}
        </h2>
        {!suggested && (
          <span
            title="Versão atual"
            className="rounded-sm border border-border px-1.5 font-mono text-xs text-muted-foreground"
          >
            v{rule.currentVersion}
          </span>
        )}
        {actions && (
          <div className="flex w-full flex-wrap gap-1 sm:ml-auto sm:w-auto">{actions}</div>
        )}
      </div>
      <div className="my-1.5 flex flex-wrap items-center gap-1.5">
        {state && !suggested && (
          <span className={cn(tagClass, "bg-muted font-medium")}>{state}</span>
        )}
        <SeverityTag severity={rule.severity} />
        <span className={tagClass}>{RULE_CATEGORY_LABELS[rule.category]}</span>
        <span className={tagClass}>{scopeLabel(rule)}</span>
        {fromAi && !suggested && (
          <span className="text-xs text-muted-foreground">
            Sugerida pela IA
            {rule.approvedAt &&
              ` · aprovada por ${rule.approvedByName ?? "Usuário removido"} em ${formatDate(rule.approvedAt)}`}
          </span>
        )}
      </div>
      <p className="max-w-[80ch] text-sm whitespace-pre-line text-muted-foreground">
        {rule.description}
      </p>
      {rule.status === "archived" && rule.scopeType === "repository" && !rule.scopeName && (
        <p className="mt-1.5 text-xs text-muted-foreground">{RULE_TEXTS.unlinkedArchived}</p>
      )}
      {suggested && (
        <p className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
          <FileText className="size-3.5 shrink-0" aria-hidden />
          {RULE_TEXTS.suggestedSource(rule.sourceDocument)}
        </p>
      )}
      {rule.conflicts.map((conflict) => (
        <div
          key={conflict.findingId}
          role="note"
          className="mt-2.5 flex items-start gap-2 rounded-md border border-l-4 border-border border-l-warning px-3 py-2 text-sm"
        >
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
          <div>
            <div className="font-medium">
              {RULE_MESSAGES.conflictWarning(conflict.ruleTitle, conflict.ruleVersion)}
            </div>
            <div className="text-muted-foreground">{conflict.explanation}</div>
          </div>
        </div>
      ))}
    </li>
  );
}

function EditorDialog({
  state,
  canManageTenant,
  projects,
  onClose,
}: {
  state: Editor;
  canManageTenant: boolean;
  projects: ScopeProject[];
  onClose: () => void;
}) {
  return (
    <Dialog open={state !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={state?.mode === "edit" ? "Editar regra" : "Nova regra"}
        className="max-h-[calc(100vh-2rem)] w-[min(680px,calc(100%-2rem))] overflow-y-auto"
      >
        {/* O formulário nasce com o diálogo: cada abertura começa do estado pedido. */}
        {state && (
          <EditorForm
            rule={state.mode === "edit" ? state.rule : null}
            canManageTenant={canManageTenant}
            projects={projects}
            onClose={onClose}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

const SCOPE_OPTIONS: ReadonlyArray<{ value: ScopeType; label: string }> = [
  { value: "tenant", label: "Toda a empresa" },
  { value: "project", label: "Projeto" },
  { value: "repository", label: "Repositório" },
];

type FormErrors = Partial<Record<"title" | "description" | "project" | "repository", string>>;

function EditorForm({
  rule,
  canManageTenant,
  projects,
  onClose,
}: {
  /** Nulo = regra nova. */
  rule: Rule | null;
  canManageTenant: boolean;
  projects: ScopeProject[];
  onClose: () => void;
}) {
  const toast = useToast();
  const id = useId();
  const [pending, startTransition] = useTransition();
  const [title, setTitle] = useState(rule?.title ?? "");
  const [description, setDescription] = useState(rule?.description ?? "");
  const [category, setCategory] = useState<RuleCategory>(rule?.category ?? "compliance");
  const [severity, setSeverity] = useState<RuleSeverity>(rule?.severity ?? "blocker");
  const [scopeType, setScopeType] = useState<ScopeType>(
    rule?.scopeType ?? (canManageTenant ? "tenant" : "project"),
  );
  const [projectId, setProjectId] = useState("");
  const [repositoryId, setRepositoryId] = useState("");
  const [repositories, setRepositories] = useState<Array<{ id: string; fullName: string }>>([]);
  const [errors, setErrors] = useState<FormErrors>({});
  const [failure, setFailure] = useState<string | null>(null);
  /** Último projeto pedido: a resposta de um pedido anterior que chega depois é descartada. */
  const requestedProject = useRef<string | null>(null);

  const scopeOptions = SCOPE_OPTIONS.filter(
    (option) => rule !== null || canManageTenant || option.value !== "tenant",
  );

  /** Repositórios do projeto escolhido, só quando o escopo é de repositório. */
  function loadRepositories(nextScope: ScopeType, nextProject: string) {
    setRepositoryId("");
    setRepositories([]);
    requestedProject.current = nextScope === "repository" && nextProject ? nextProject : null;
    if (requestedProject.current === null) return;
    startTransition(async () => {
      const result = await listProjectRepositoriesAction(nextProject);
      if (requestedProject.current !== nextProject) return;
      if (result.ok) setRepositories(result.data);
      else setFailure(result.message);
    });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFailure(null);
    // O alvo do escopo é conferido aqui: sem projeto escolhido, a API só saberia dizer que falta o repositório.
    if (!rule && scopeType !== "tenant") {
      if (!projectId) return setErrors({ project: RULE_MESSAGES.noProject });
      if (scopeType === "repository" && !repositoryId) {
        return setErrors({ repository: RULE_MESSAGES.noRepository });
      }
    }
    const input = {
      title,
      description,
      category,
      severity,
      scopeType,
      scopeId: rule
        ? (rule.scopeId ?? null)
        : scopeType === "tenant"
          ? null
          : scopeType === "project"
            ? projectId
            : repositoryId,
    };
    startTransition(async () => {
      let result;
      if (rule) {
        const updated = await updateRuleAction(rule.id, input);
        // A versão só sobe quando o conteúdo muda.
        if (updated.ok) {
          toast(
            updated.version > rule.currentVersion
              ? RULE_TEXTS.updated(updated.version)
              : RULE_TEXTS.unchanged,
          );
        }
        result = updated;
      } else {
        result = await createRuleAction(input);
        if (result.ok) toast(RULE_MESSAGES.created);
      }
      if (result.ok) return onClose();
      // Cada campo com erro da API vai para o seu lugar no formulário; sem campo, o alerta geral.
      const fields = result.fields ?? {};
      const next: FormErrors = {};
      if (fields.title) next.title = fields.title;
      if (fields.description) next.description = fields.description;
      if (fields.scopeId)
        next[scopeType === "repository" ? "repository" : "project"] = fields.scopeId;
      const placed = Object.keys(next).length > 0;
      setErrors(next);
      setFailure(placed ? null : result.message);
    });
  }

  const field = "mb-4 flex flex-col gap-1.5";
  const label = "text-sm font-medium";
  const help = "text-xs text-muted-foreground";

  return (
    <form noValidate onSubmit={submit}>
      <div className="px-5 py-4">
        {failure && <Alert>{failure}</Alert>}
        <div className={field}>
          <label htmlFor={`${id}-titulo`} className={label}>
            Título
          </label>
          <input
            id={`${id}-titulo`}
            type="text"
            autoComplete="off"
            maxLength={RULE_LIMITS.title}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            aria-invalid={Boolean(errors.title)}
            aria-describedby={errors.title ? `${id}-titulo-erro` : undefined}
            className={inputClass}
          />
          {errors.title && <FieldError id={`${id}-titulo-erro`}>{errors.title}</FieldError>}
        </div>
        <div className={field}>
          <label htmlFor={`${id}-descricao`} className={label}>
            Descrição
          </label>
          <textarea
            id={`${id}-descricao`}
            rows={4}
            maxLength={RULE_LIMITS.description}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            aria-invalid={Boolean(errors.description)}
            aria-describedby={`${id}-descricao-ajuda`}
            className={textareaClass}
          />
          {errors.description ? (
            <FieldError id={`${id}-descricao-ajuda`}>{errors.description}</FieldError>
          ) : (
            <span id={`${id}-descricao-ajuda`} className={help}>
              {RULE_TEXTS.descriptionHelp}
            </span>
          )}
        </div>
        <div className="grid gap-x-4 sm:grid-cols-2">
          <div className="mb-2 flex flex-col gap-1.5">
            <label htmlFor={`${id}-categoria`} className={label}>
              Categoria
            </label>
            <select
              id={`${id}-categoria`}
              value={category}
              onChange={(e) => setCategory(e.target.value as RuleCategory)}
              className={inputClass}
            >
              {RULE_CATEGORIES.map((value) => (
                <option key={value} value={value}>
                  {RULE_CATEGORY_LABELS[value]}
                </option>
              ))}
            </select>
          </div>
          <div className="mb-2 flex flex-col gap-1.5">
            <label htmlFor={`${id}-severidade`} className={label}>
              Severidade
            </label>
            <select
              id={`${id}-severidade`}
              value={severity}
              onChange={(e) => setSeverity(e.target.value as RuleSeverity)}
              aria-describedby={`${id}-severidade-ajuda`}
              className={inputClass}
            >
              {RULE_SEVERITIES.map((value) => (
                <option key={value} value={value}>
                  {RULE_SEVERITY_LABELS[value]}
                </option>
              ))}
            </select>
          </div>
        </div>
        <p id={`${id}-severidade-ajuda`} className={cn(help, "mb-4")}>
          {RULE_MESSAGES.severityHelp}
        </p>

        <fieldset className="mb-3.5 min-w-0 rounded-md border border-border px-3.5 pt-2 pb-3">
          <legend className="px-1.5 text-[13px] font-semibold">Escopo</legend>
          <div className="mb-3 flex flex-wrap gap-x-4 gap-y-1.5 text-sm">
            {scopeOptions.map((option) => (
              <label key={option.value} className="inline-flex items-center gap-1.5">
                <input
                  type="radio"
                  name={`${id}-escopo`}
                  value={option.value}
                  checked={scopeType === option.value}
                  disabled={rule !== null}
                  onChange={() => {
                    setScopeType(option.value);
                    setErrors({});
                    loadRepositories(option.value, projectId);
                  }}
                />
                {option.label}
              </label>
            ))}
          </div>
          {rule ? (
            <>
              {rule.scopeType !== "tenant" && <p className="mb-1.5 text-sm">{scopeLabel(rule)}</p>}
              <p className={help}>{RULE_MESSAGES.immutableScope}</p>
            </>
          ) : (
            scopeType !== "tenant" && (
              <div className="grid gap-x-4 sm:grid-cols-2">
                <div className="mb-1 flex flex-col gap-1.5">
                  <label htmlFor={`${id}-projeto`} className={label}>
                    Projeto
                  </label>
                  <select
                    id={`${id}-projeto`}
                    value={projectId}
                    onChange={(e) => {
                      setProjectId(e.target.value);
                      setErrors({});
                      loadRepositories(scopeType, e.target.value);
                    }}
                    aria-invalid={Boolean(errors.project)}
                    aria-describedby={errors.project ? `${id}-projeto-erro` : undefined}
                    className={inputClass}
                  >
                    <option value="">Escolha um projeto</option>
                    {projects.map((project) => (
                      <option key={project.id} value={project.id}>
                        {project.name}
                      </option>
                    ))}
                  </select>
                  {errors.project && (
                    <FieldError id={`${id}-projeto-erro`}>{errors.project}</FieldError>
                  )}
                </div>
                {scopeType === "repository" && (
                  <div className="mb-1 flex flex-col gap-1.5">
                    <label htmlFor={`${id}-repositorio`} className={label}>
                      Repositório
                    </label>
                    <select
                      id={`${id}-repositorio`}
                      value={repositoryId}
                      onChange={(e) => {
                        setRepositoryId(e.target.value);
                        setErrors({});
                      }}
                      aria-invalid={Boolean(errors.repository)}
                      aria-describedby={`${id}-repositorio-ajuda`}
                      className={inputClass}
                    >
                      <option value="">Escolha um repositório</option>
                      {repositories.map((repository) => (
                        <option key={repository.id} value={repository.id}>
                          {repository.fullName}
                        </option>
                      ))}
                    </select>
                    {errors.repository ? (
                      <FieldError id={`${id}-repositorio-ajuda`}>{errors.repository}</FieldError>
                    ) : (
                      <span id={`${id}-repositorio-ajuda`} className={help}>
                        Repositórios vinculados ao projeto escolhido.
                      </span>
                    )}
                  </div>
                )}
              </div>
            )
          )}
        </fieldset>

        {rule && (
          <p className={help}>
            Salvar cria a versão {rule.currentVersion + 1}. As specs já aprovadas continuam citando
            a versão que usaram.
          </p>
        )}
      </div>
      <div className="flex justify-end gap-2 px-5 pb-5">
        <DialogClose asChild>
          <Button variant="outline">Cancelar</Button>
        </DialogClose>
        <Button type="submit" disabled={pending}>
          Salvar regra
        </Button>
      </div>
    </form>
  );
}

function HistoryDialog({ rule, onClose }: { rule: Rule | null; onClose: () => void }) {
  return (
    <Dialog open={rule !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title="Histórico de versões"
        description={rule?.title}
        className="max-h-[calc(100vh-2rem)] w-[min(680px,calc(100%-2rem))] overflow-y-auto"
      >
        {rule && <HistoryBody rule={rule} />}
        <div className="flex justify-end px-5 pb-5">
          <DialogClose asChild>
            <Button variant="outline">Fechar</Button>
          </DialogClose>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function HistoryBody({ rule }: { rule: Rule }) {
  const [versions, setVersions] = useState<RuleVersion[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    void listRuleVersionsAction(rule.id).then((result) => {
      if (!current) return;
      if (result.ok) setVersions(result.data);
      else setError(result.message);
    });
    return () => {
      current = false;
    };
  }, [rule.id]);

  /** Sem autor: a versão sugerida pela IA (a primeira, com documento de origem) ou a do comando de exemplo. */
  const author = (version: RuleVersion) =>
    version.createdByName ??
    (version.createdBy
      ? "Usuário removido"
      : rule.sourceDocumentVersionId && version.version === 1
        ? "Sugerida pela IA"
        : "Sistema");

  return (
    <div className="px-5 py-4">
      {error && <Alert>{error}</Alert>}
      {!versions && !error && <p className="text-sm text-muted-foreground">Carregando…</p>}
      {versions && (
        <>
          <ol className="mb-4">
            {versions.map((version) => (
              <li key={version.id} className="border-b border-border py-3 first:pt-0">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <strong>Versão {version.version}</strong>
                  {version.version === rule.currentVersion && (
                    <span className={tagClass}>Atual</span>
                  )}
                  <span className="text-muted-foreground">
                    {author(version)} · {formatDateTime(version.createdAt)}
                  </span>
                </div>
                {/* O título também é versionado: aparece quando difere do atual. */}
                {version.title !== rule.title && (
                  <div className="mt-1.5 text-sm font-medium">{version.title}</div>
                )}
                <div className="my-1.5 flex flex-wrap items-center gap-1.5">
                  <SeverityTag severity={version.severity} />
                  <span className={tagClass}>{RULE_CATEGORY_LABELS[version.category]}</span>
                </div>
                <p className="text-sm whitespace-pre-line text-muted-foreground">
                  {version.description}
                </p>
              </li>
            ))}
          </ol>
          <p className="text-xs text-muted-foreground">{RULE_TEXTS.historyAuthors}</p>
        </>
      )}
    </div>
  );
}

function ConfirmDialog({
  state,
  pending,
  onClose,
  onConfirm,
}: {
  state: Confirm;
  pending: boolean;
  onClose: () => void;
  onConfirm: (state: NonNullable<Confirm>) => void;
}) {
  const archive = state?.action === "archive";
  return (
    <Dialog open={state !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent title={archive ? "Arquivar regra?" : "Recusar regra sugerida?"}>
        <div className="px-5 pt-3 text-sm">
          <p className="mb-2 font-semibold">{state?.rule.title}</p>
          <p>{archive ? RULE_TEXTS.archive : RULE_TEXTS.reject}</p>
        </div>
        <div className="flex justify-end gap-2 px-5 py-5">
          <DialogClose asChild>
            <Button variant="outline">Cancelar</Button>
          </DialogClose>
          <Button
            variant="destructive"
            disabled={pending}
            onClick={() => state && onConfirm(state)}
          >
            {archive ? "Arquivar" : "Recusar"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
