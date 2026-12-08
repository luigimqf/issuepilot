"use client";

import {
  INGESTION_STATUS_LABELS,
  INGESTION_STATUSES,
  KNOWLEDGE_DOC_TYPE_LABELS,
  KNOWLEDGE_DOC_TYPES,
  KNOWLEDGE_LIMITS,
  KNOWLEDGE_MESSAGES,
  type ApiErrorBody,
  type IngestionStatus,
  type KnowledgeDocType,
  type KnowledgeDocument,
  type KnowledgeDocumentVersion,
  type ScopeType,
} from "@issue-pilot/contracts";
import { AlertCircle, BookOpen, Check, FileText, History, RefreshCw, Upload } from "lucide-react";
import { useRouter } from "next/navigation";
import {
  useEffect,
  useId,
  useRef,
  useState,
  useTransition,
  type ChangeEvent,
  type DragEvent,
  type FormEvent,
  type ReactNode,
} from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { Alert, FieldError, inputClass, Notice } from "@/components/ui/form";
import { ToastProvider, useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import { archiveDocumentAction, listProjectRepositoriesAction } from "./actions";
import {
  ACCEPTED_EXTENSIONS,
  checkKnowledgeFile,
  DEFAULT_FILTERS,
  documentCount,
  formatBytes,
  inUseNotice,
  isBusy,
  KNOWLEDGE_TEXTS,
  knowledgeHref,
  PAGE_SIZE,
  REFRESH_INTERVAL_MS,
  restrictedNotice,
  scopeLabel,
  TENANT_SCOPE_FILTER,
  UPLOAD_PATH,
  type KnowledgeFilters,
} from "./knowledge-options";

// Textos da spec (specs/features/006-base-conhecimento/spec.md › Textos da interface) e do mockup aprovado
// (design/telas/base-de-conhecimento.html).

const DATE_TIME_FORMAT = new Intl.DateTimeFormat("pt-BR", {
  timeZone: "America/Sao_Paulo",
  dateStyle: "short",
  timeStyle: "short",
});
/** "07/12/2026 14:32" (o formato curto do pt-BR põe vírgula entre a data e a hora). */
const formatDateTime = (iso: string) => DATE_TIME_FORMAT.format(new Date(iso)).replace(",", "");

// A cor do status fica só no ponto; o texto segue na cor normal (contraste em texto pequeno).
const STATUS_DOTS: Record<IngestionStatus, string> = {
  pending: "border border-muted-foreground",
  processing: "bg-primary animate-pulse motion-reduce:animate-none",
  indexed: "bg-success",
  failed: "bg-danger",
};

const ACCEPT = ACCEPTED_EXTENSIONS.join(",");

export interface ScopeProject {
  id: string;
  name: string;
}

interface Props {
  filters: KnowledgeFilters;
  /** A página pedida, com os filtros. Documentos arquivados não entram. */
  documents: KnowledgeDocument[];
  total: number;
  /** Não há documento nenhum (sem filtro aplicado). */
  noDocuments: boolean;
  /** Documentos desta página em que o usuário tem `knowledge.upload` no escopo gravado. */
  manageableDocumentIds: string[];
  canManageTenant: boolean;
  managedProjectNames: string[];
  /** Projetos ativos em que o usuário pode enviar documentos. */
  uploadProjects: ScopeProject[];
  /** Projetos que o usuário enxerga, para o filtro de escopo. */
  filterProjects: ScopeProject[];
}

export function KnowledgeScreen(props: Props) {
  return (
    <ToastProvider>
      <Screen {...props} />
    </ToastProvider>
  );
}

/** A versão atual do documento (a API devolve as versões da mais nova para a mais antiga). */
const currentVersionOf = (document: KnowledgeDocument): KnowledgeDocumentVersion =>
  document.versions.find((version) => version.version === document.currentVersion) ??
  document.versions[0]!;

type SendResult = { ok: true } | { ok: false; status: number; error: ApiErrorBody };

/** Envia o multipart ao Route Handler do console, que repassa à API com a sessão do usuário. */
async function sendFile(form: FormData, documentId?: string): Promise<SendResult> {
  const unexpected: ApiErrorBody = { code: "INTERNAL_ERROR", message: "Erro inesperado." };
  try {
    const response = await fetch(
      documentId ? `${UPLOAD_PATH}?documentId=${encodeURIComponent(documentId)}` : UPLOAD_PATH,
      { method: "POST", body: form },
    );
    if (response.ok) return { ok: true };
    const body = (await response.json().catch(() => null)) as ApiErrorBody | null;
    return { ok: false, status: response.status, error: body?.message ? body : unexpected };
  } catch {
    return { ok: false, status: 0, error: unexpected };
  }
}

function Screen({
  filters,
  documents,
  total,
  noDocuments,
  manageableDocumentIds,
  canManageTenant,
  managedProjectNames,
  uploadProjects,
  filterProjects,
}: Props) {
  const toast = useToast();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  /** Arquivo recusado na escolha (formato ou tamanho), mostrado acima da área de envio. */
  const [rejected, setRejected] = useState<{ name: string; message: string } | null>(null);
  const [chosen, setChosen] = useState<File | null>(null);
  const [historyId, setHistoryId] = useState<string | null>(null);
  const [newVersion, setNewVersion] = useState<KnowledgeDocument | null>(null);
  const [archiving, setArchiving] = useState<KnowledgeDocument | null>(null);
  const [pending, startTransition] = useTransition();

  const canUpload = canManageTenant || uploadProjects.length > 0;
  const managesSomething = canManageTenant || managedProjectNames.length > 0;
  const canManage = (document: KnowledgeDocument) => manageableDocumentIds.includes(document.id);
  // O alerta de uma ação que falhou não acompanha a navegação para outra página ou filtro.
  const navigate = (href: string) => {
    setError(null);
    router.push(href);
  };
  const go = (next: Partial<KnowledgeFilters>) =>
    navigate(knowledgeHref({ ...filters, page: 1, ...next }));

  // Enquanto houver documento na fila ou indexando, a lista é recarregada sozinha.
  const busy = documents.some((document) => isBusy(currentVersionOf(document).ingestionStatus));
  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(() => router.refresh(), REFRESH_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [busy, router]);

  /** Arquivo escolhido ou solto: confere formato e tamanho e abre o diálogo de envio. */
  const choose = (file: File | undefined) => {
    if (!file) return;
    const message = checkKnowledgeFile(file);
    setRejected(message ? { name: file.name, message } : null);
    setChosen(message ? null : file);
  };

  const archive = (document: KnowledgeDocument) =>
    startTransition(async () => {
      const result = await archiveDocumentAction(document.id);
      setArchiving(null);
      setError(result.ok ? null : result.message);
      if (result.ok) toast(KNOWLEDGE_TEXTS.archived);
    });

  const history = documents.find((document) => document.id === historyId) ?? null;
  const from = (filters.page - 1) * PAGE_SIZE + 1;

  return (
    <div>
      <div className="mb-5">
        <h1 className="text-xl font-semibold">{KNOWLEDGE_MESSAGES.title}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{KNOWLEDGE_TEXTS.help}</p>
      </div>

      {error && <Alert>{error}</Alert>}
      {!managesSomething && <Notice>{KNOWLEDGE_TEXTS.readOnly}</Notice>}
      {/* Só projetos ativos: em projeto arquivado não se envia documento novo (como nas outras telas). */}
      {!canManageTenant && uploadProjects.length > 0 && (
        <Notice>{restrictedNotice(uploadProjects.map((project) => project.name))}</Notice>
      )}

      {canUpload && (
        <>
          {rejected && (
            <Alert>
              <strong className="block [overflow-wrap:anywhere]">{rejected.name}</strong>
              <span>{rejected.message}</span>
            </Alert>
          )}
          <DropZone onChoose={choose} />
        </>
      )}

      {!noDocuments && (
        <div className="mb-4 flex flex-wrap items-end gap-3">
          <Filter
            label="Status"
            value={filters.status ?? ""}
            onChange={(value) => go({ status: (value || null) as IngestionStatus | null })}
          >
            <option value="">Todos</option>
            {INGESTION_STATUSES.map((status) => (
              <option key={status} value={status}>
                {INGESTION_STATUS_LABELS[status]}
              </option>
            ))}
          </Filter>
          <Filter
            label="Tipo de documento"
            value={filters.docType ?? ""}
            onChange={(value) => go({ docType: (value || null) as KnowledgeDocType | null })}
          >
            <option value="">Todos</option>
            {KNOWLEDGE_DOC_TYPES.map((docType) => (
              <option key={docType} value={docType}>
                {KNOWLEDGE_DOC_TYPE_LABELS[docType]}
              </option>
            ))}
          </Filter>
          <Filter
            label="Escopo"
            value={filters.scope ?? ""}
            onChange={(value) => go({ scope: value || null })}
          >
            <option value="">Todos</option>
            <option value={TENANT_SCOPE_FILTER}>Toda a empresa</option>
            {filterProjects.map((project) => (
              <option key={project.id} value={project.id}>
                Projeto {project.name}
              </option>
            ))}
          </Filter>
        </div>
      )}

      {noDocuments ? (
        <Empty title={KNOWLEDGE_TEXTS.empty} icon>
          {KNOWLEDGE_TEXTS.emptyHelp}
        </Empty>
      ) : documents.length === 0 ? (
        <Empty title={KNOWLEDGE_TEXTS.noMatch}>
          <Button
            size="sm"
            variant="outline"
            className="mt-2"
            onClick={() => navigate(knowledgeHref(DEFAULT_FILTERS))}
          >
            Limpar filtros
          </Button>
        </Empty>
      ) : (
        <>
          {/* Como no mockup, quem só lê não vê a nota da atualização automática (a lista se atualiza igual). */}
          {busy && managesSomething && (
            <p className="mb-2 flex items-start gap-1.5 text-xs text-muted-foreground sm:items-center">
              <RefreshCw className="size-3.5 shrink-0" aria-hidden />
              {KNOWLEDGE_TEXTS.autoRefresh}
            </p>
          )}
          <ul aria-label="Documentos" className="mb-4 rounded-lg border border-border">
            {documents.map((document) => (
              <DocumentItem
                key={document.id}
                document={document}
                actions={
                  managesSomething && (
                    <>
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`Histórico de ${document.title}`}
                        onClick={() => setHistoryId(document.id)}
                      >
                        <History aria-hidden />
                        Histórico
                      </Button>
                      {canManage(document) && (
                        <>
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={pending}
                            aria-label={`${KNOWLEDGE_MESSAGES.newVersion} de ${document.title}`}
                            onClick={() => setNewVersion(document)}
                          >
                            {KNOWLEDGE_MESSAGES.newVersion}
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={pending}
                            aria-label={`${KNOWLEDGE_MESSAGES.archive} ${document.title}`}
                            onClick={() => setArchiving(document)}
                          >
                            {KNOWLEDGE_MESSAGES.archive}
                          </Button>
                        </>
                      )}
                    </>
                  )
                }
              />
            ))}
          </ul>
          <div className="flex items-center justify-between gap-4 text-sm">
            <span className="text-muted-foreground">{documentCount(total)}</span>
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
                disabled={from + documents.length - 1 >= total}
                onClick={() => go({ page: filters.page + 1 })}
              >
                Próxima
              </Button>
            </div>
          </div>
        </>
      )}

      <UploadDialog
        file={chosen}
        canManageTenant={canManageTenant}
        projects={uploadProjects}
        onClose={() => setChosen(null)}
      />
      <HistoryDialog document={history} onClose={() => setHistoryId(null)} />
      <NewVersionDialog document={newVersion} onClose={() => setNewVersion(null)} />
      <ArchiveDialog
        document={archiving}
        pending={pending}
        onClose={() => setArchiving(null)}
        onConfirm={archive}
      />
    </div>
  );
}

const tagClass =
  "inline-flex items-center gap-1.5 rounded-full border border-border px-2 py-px text-xs whitespace-nowrap";
const versionClass =
  "rounded-sm border border-border px-1.5 font-mono text-xs text-muted-foreground";
const wideDialog = "max-h-[calc(100vh-2rem)] w-[min(680px,calc(100%-2rem))] overflow-y-auto";
const fieldClass = "mb-4 flex flex-col gap-1.5";
const labelClass = "text-sm font-medium";
const helpClass = "text-xs text-muted-foreground";

function StatusTag({ status }: { status: IngestionStatus }) {
  return (
    <span className={tagClass}>
      <span className={cn("size-2 rounded-full", STATUS_DOTS[status])} aria-hidden />
      {INGESTION_STATUS_LABELS[status]}
    </span>
  );
}

function Empty({ title, icon, children }: { title: string; icon?: boolean; children?: ReactNode }) {
  return (
    <div className="mb-4 rounded-lg border border-border px-4 py-10 text-center text-sm text-muted-foreground">
      {icon && <BookOpen className="mx-auto mb-2 size-7" aria-hidden />}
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

/** Área de arrastar e soltar; o clique abre a escolha de arquivo. Um arquivo por vez. */
function DropZone({ onChoose }: { onChoose: (file: File | undefined) => void }) {
  const [dragging, setDragging] = useState(false);
  const onDrag = (event: DragEvent<HTMLLabelElement>) => {
    event.preventDefault();
    setDragging(event.type !== "dragleave");
  };
  const onDrop = (event: DragEvent<HTMLLabelElement>) => {
    event.preventDefault();
    setDragging(false);
    onChoose(event.dataTransfer.files[0]);
  };
  const onChange = (event: ChangeEvent<HTMLInputElement>) => {
    onChoose(event.target.files?.[0]);
    // Escolher o mesmo arquivo de novo precisa disparar a mudança outra vez.
    event.target.value = "";
  };
  return (
    <label
      onDragEnter={onDrag}
      onDragOver={onDrag}
      onDragLeave={onDrag}
      onDrop={onDrop}
      className={cn(
        "mb-5 flex cursor-pointer flex-col items-center gap-1 rounded-lg border-2 border-dashed border-border bg-muted px-4 py-6 text-center text-sm hover:border-primary has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring",
        dragging && "border-primary bg-background",
      )}
    >
      <Upload className="size-6 text-muted-foreground" aria-hidden />
      <span className="font-medium">
        {dragging ? KNOWLEDGE_TEXTS.dropping : KNOWLEDGE_MESSAGES.dropArea}
      </span>
      {/* Texto na cor normal: o cinza de apoio sobre o fundo `muted` não passa no contraste (4,34:1). */}
      <span className="text-xs">{KNOWLEDGE_TEXTS.dropHelp}</span>
      <input type="file" accept={ACCEPT} onChange={onChange} className="sr-only" />
    </label>
  );
}

function DocumentItem({ document, actions }: { document: KnowledgeDocument; actions: ReactNode }) {
  const current = currentVersionOf(document);
  const inUse = inUseNotice(document, current.ingestionStatus);
  return (
    <li className="border-b border-border px-4 py-3.5 last:border-b-0">
      <div className="flex flex-wrap items-center gap-2">
        <FileText className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <h2 className="text-sm font-semibold [overflow-wrap:anywhere]">{document.title}</h2>
        <span title="Versão atual" className={versionClass}>
          v{document.currentVersion}
        </span>
        <StatusTag status={current.ingestionStatus} />
        {actions && (
          <div className="flex w-full flex-wrap gap-1 sm:ml-auto sm:w-auto">{actions}</div>
        )}
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
        <span className={tagClass}>{KNOWLEDGE_DOC_TYPE_LABELS[document.docType]}</span>
        <span className={tagClass}>{scopeLabel(document)}</span>
        <span className="text-xs text-muted-foreground">
          Enviado por {current.uploadedByName ?? "Usuário removido"} em{" "}
          {formatDateTime(current.createdAt)} · {formatBytes(current.sizeBytes)}
        </span>
      </div>
      {current.ingestionStatus === "failed" && current.ingestionError && (
        <div className="mt-2.5 flex items-start gap-2 rounded-md border border-l-4 border-border border-l-danger px-3 py-2 text-sm">
          <AlertCircle className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden />
          <div>{current.ingestionError}</div>
        </div>
      )}
      {inUse && (
        <p className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
          <Check className="size-3.5 shrink-0" aria-hidden />
          {inUse}
        </p>
      )}
    </li>
  );
}

function FileChip({ file }: { file: File }) {
  return (
    <div className="mb-4 flex items-center gap-2 rounded-md border border-border bg-muted px-3 py-2 text-sm">
      <FileText className="size-4 shrink-0" aria-hidden />
      <span className="font-medium [overflow-wrap:anywhere]">{file.name}</span>
      <span className="ml-auto text-xs whitespace-nowrap">{formatBytes(file.size)}</span>
    </div>
  );
}

function UploadDialog({
  file,
  canManageTenant,
  projects,
  onClose,
}: {
  file: File | null;
  canManageTenant: boolean;
  projects: ScopeProject[];
  onClose: () => void;
}) {
  return (
    <Dialog open={file !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent title={KNOWLEDGE_TEXTS.uploadTitle} className={wideDialog}>
        {/* O formulário nasce com o diálogo: cada arquivo escolhido começa do zero. */}
        {file && (
          <UploadForm
            file={file}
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

type FormErrors = Partial<Record<"title" | "project" | "repository", string>>;

function UploadForm({
  file,
  canManageTenant,
  projects,
  onClose,
}: {
  file: File;
  canManageTenant: boolean;
  projects: ScopeProject[];
  onClose: () => void;
}) {
  const toast = useToast();
  const router = useRouter();
  const id = useId();
  const [, startTransition] = useTransition();
  const [sending, setSending] = useState(false);
  const [title, setTitle] = useState(file.name.slice(0, KNOWLEDGE_LIMITS.title));
  const [docType, setDocType] = useState<KnowledgeDocType>("compliance");
  const [scopeType, setScopeType] = useState<ScopeType>(canManageTenant ? "tenant" : "project");
  const [projectId, setProjectId] = useState("");
  const [repositoryId, setRepositoryId] = useState("");
  const [repositories, setRepositories] = useState<Array<{ id: string; fullName: string }>>([]);
  const [errors, setErrors] = useState<FormErrors>({});
  const [failure, setFailure] = useState<string | null>(null);
  /** Último projeto pedido: a resposta de um pedido anterior que chega depois é descartada. */
  const requestedProject = useRef<string | null>(null);

  const scopeOptions = SCOPE_OPTIONS.filter(
    (option) => canManageTenant || option.value !== "tenant",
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

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFailure(null);
    if (title.trim().length < KNOWLEDGE_LIMITS.titleMin) {
      return setErrors({ title: KNOWLEDGE_MESSAGES.titleTooShort });
    }
    if (scopeType !== "tenant") {
      if (!projectId) return setErrors({ project: KNOWLEDGE_MESSAGES.noProject });
      if (scopeType === "repository" && !repositoryId) {
        return setErrors({ repository: KNOWLEDGE_MESSAGES.noRepository });
      }
    }
    setErrors({});
    // Os campos de texto vão antes do arquivo no multipart.
    const form = new FormData();
    form.set("title", title.trim());
    form.set("docType", docType);
    form.set("scopeType", scopeType);
    if (scopeType !== "tenant") {
      form.set("scopeId", scopeType === "project" ? projectId : repositoryId);
    }
    form.set("file", file);
    setSending(true);
    const result = await sendFile(form);
    setSending(false);
    if (result.ok) {
      toast(KNOWLEDGE_TEXTS.uploaded);
      onClose();
      return router.refresh();
    }
    // Cada campo com erro da API vai para o seu lugar no formulário; sem campo, o alerta geral.
    const next: FormErrors = {};
    for (const detail of result.error.details ?? []) {
      if (!detail.message) continue;
      if (detail.field === "title") next.title ??= detail.message;
      if (detail.field === "scopeId") {
        next[scopeType === "repository" ? "repository" : "project"] ??= detail.message;
      }
    }
    setErrors(next);
    setFailure(Object.keys(next).length > 0 ? null : result.error.message);
  }

  return (
    <form noValidate onSubmit={submit}>
      <div className="px-5 py-4">
        {failure && <Alert>{failure}</Alert>}
        <FileChip file={file} />
        <div className={fieldClass}>
          <label htmlFor={`${id}-titulo`} className={labelClass}>
            Título
          </label>
          <input
            id={`${id}-titulo`}
            type="text"
            autoComplete="off"
            maxLength={KNOWLEDGE_LIMITS.title}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            aria-invalid={Boolean(errors.title)}
            aria-describedby={`${id}-titulo-ajuda`}
            className={inputClass}
          />
          {errors.title ? (
            <FieldError id={`${id}-titulo-ajuda`}>{errors.title}</FieldError>
          ) : (
            <span id={`${id}-titulo-ajuda`} className={helpClass}>
              {KNOWLEDGE_TEXTS.titleHelp}
            </span>
          )}
        </div>
        <div className={fieldClass}>
          <label htmlFor={`${id}-tipo`} className={labelClass}>
            Tipo de documento
          </label>
          <select
            id={`${id}-tipo`}
            value={docType}
            onChange={(e) => setDocType(e.target.value as KnowledgeDocType)}
            aria-describedby={`${id}-tipo-ajuda`}
            className={inputClass}
          >
            {KNOWLEDGE_DOC_TYPES.map((value) => (
              <option key={value} value={value}>
                {KNOWLEDGE_DOC_TYPE_LABELS[value]}
              </option>
            ))}
          </select>
          <span id={`${id}-tipo-ajuda`} className={helpClass}>
            {KNOWLEDGE_TEXTS.docTypeHelp}
          </span>
        </div>

        <fieldset className="min-w-0 rounded-md border border-border px-3.5 pt-2 pb-3">
          <legend className="px-1.5 text-[13px] font-semibold">Escopo</legend>
          <div className="mb-3 flex flex-wrap gap-x-4 gap-y-1.5 text-sm">
            {scopeOptions.map((option) => (
              <label key={option.value} className="inline-flex items-center gap-1.5">
                <input
                  type="radio"
                  name={`${id}-escopo`}
                  value={option.value}
                  checked={scopeType === option.value}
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
          {scopeType !== "tenant" && (
            <div className="grid gap-x-4 sm:grid-cols-2">
              <div className="mb-1 flex flex-col gap-1.5">
                <label htmlFor={`${id}-projeto`} className={labelClass}>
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
                  <label htmlFor={`${id}-repositorio`} className={labelClass}>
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
                    <span id={`${id}-repositorio-ajuda`} className={helpClass}>
                      {KNOWLEDGE_TEXTS.repositoriesHelp}
                    </span>
                  )}
                </div>
              )}
            </div>
          )}
          <p className={cn(helpClass, "mt-2")}>{KNOWLEDGE_TEXTS.scopeHelp}</p>
        </fieldset>
      </div>
      <div className="flex justify-end gap-2 px-5 pb-5">
        <DialogClose asChild>
          <Button variant="outline">Cancelar</Button>
        </DialogClose>
        <Button type="submit" disabled={sending}>
          {sending ? "Enviando…" : "Enviar"}
        </Button>
      </div>
    </form>
  );
}

function HistoryDialog({
  document,
  onClose,
}: {
  document: KnowledgeDocument | null;
  onClose: () => void;
}) {
  return (
    <Dialog open={document !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={document ? `Histórico de ${document.title}` : "Histórico"}
        className={wideDialog}
      >
        {document && (
          <ol aria-label="Versões, da mais nova para a mais antiga" className="px-5 py-4">
            {document.versions.map((version) => (
              <li
                key={version.id}
                className="border-b border-border py-3 first:pt-0 last:border-b-0"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className={versionClass}>v{version.version}</span>
                  <StatusTag status={version.ingestionStatus} />
                  {version.version === document.indexedVersion && (
                    <span className={tagClass}>{KNOWLEDGE_TEXTS.inUse}</span>
                  )}
                </div>
                <div className="mt-1.5 text-xs text-muted-foreground [overflow-wrap:anywhere]">
                  {version.fileName} · {formatBytes(version.sizeBytes)} · enviada por{" "}
                  {version.uploadedByName ?? "Usuário removido"} em{" "}
                  {formatDateTime(version.createdAt)}
                </div>
              </li>
            ))}
          </ol>
        )}
        <div className="flex justify-end px-5 pb-5">
          <DialogClose asChild>
            <Button variant="outline">Fechar</Button>
          </DialogClose>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function NewVersionDialog({
  document,
  onClose,
}: {
  document: KnowledgeDocument | null;
  onClose: () => void;
}) {
  return (
    <Dialog open={document !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={`${KNOWLEDGE_MESSAGES.newVersion}${document ? ` de ${document.title}` : ""}`}
      >
        {document && <NewVersionForm document={document} onClose={onClose} />}
      </DialogContent>
    </Dialog>
  );
}

function NewVersionForm({
  document,
  onClose,
}: {
  document: KnowledgeDocument;
  onClose: () => void;
}) {
  const toast = useToast();
  const router = useRouter();
  const id = useId();
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFailure(null);
    const problem = file ? checkKnowledgeFile(file) : KNOWLEDGE_MESSAGES.noFile;
    setFileError(problem);
    if (!file || problem) return;
    const form = new FormData();
    form.set("file", file);
    setSending(true);
    const result = await sendFile(form, document.id);
    setSending(false);
    if (result.ok) {
      toast(KNOWLEDGE_TEXTS.versionUploaded);
      onClose();
      return router.refresh();
    }
    // Formato e tamanho recusados pela API aparecem no campo do arquivo; o resto, no alerta.
    if (result.status === 413 || result.status === 415) setFileError(result.error.message);
    else setFailure(result.error.message);
  }

  return (
    <form noValidate onSubmit={submit}>
      <div className="px-5 py-4">
        {failure && <Alert>{failure}</Alert>}
        <div className={fieldClass}>
          <label htmlFor={`${id}-arquivo`} className={labelClass}>
            Arquivo
          </label>
          <input
            id={`${id}-arquivo`}
            type="file"
            accept={ACCEPT}
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
              setFileError(null);
            }}
            aria-invalid={Boolean(fileError)}
            aria-describedby={`${id}-arquivo-ajuda`}
            className="w-full text-sm file:mr-3 file:h-8 file:cursor-pointer file:rounded-md file:border file:border-solid file:border-border file:bg-background file:px-3 file:text-sm file:font-medium file:text-foreground"
          />
          {fileError ? (
            <FieldError id={`${id}-arquivo-ajuda`}>{fileError}</FieldError>
          ) : (
            <span id={`${id}-arquivo-ajuda`} className={helpClass}>
              {KNOWLEDGE_TEXTS.versionFileHelp}
            </span>
          )}
        </div>
        <p className={helpClass}>{KNOWLEDGE_TEXTS.versionHelp}</p>
      </div>
      <div className="flex justify-end gap-2 px-5 pb-5">
        <DialogClose asChild>
          <Button variant="outline">Cancelar</Button>
        </DialogClose>
        <Button type="submit" disabled={sending}>
          {KNOWLEDGE_MESSAGES.newVersion}
        </Button>
      </div>
    </form>
  );
}

function ArchiveDialog({
  document,
  pending,
  onClose,
  onConfirm,
}: {
  document: KnowledgeDocument | null;
  pending: boolean;
  onClose: () => void;
  onConfirm: (document: KnowledgeDocument) => void;
}) {
  return (
    <Dialog open={document !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        role="alertdialog"
        title={`${KNOWLEDGE_MESSAGES.archive} ${document?.title ?? ""}?`}
        description={KNOWLEDGE_TEXTS.archive}
      >
        <div className="flex justify-end gap-2 px-5 py-5">
          <DialogClose asChild>
            <Button variant="outline">Cancelar</Button>
          </DialogClose>
          <Button
            variant="destructive"
            disabled={pending}
            onClick={() => document && onConfirm(document)}
          >
            {KNOWLEDGE_MESSAGES.archive}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
