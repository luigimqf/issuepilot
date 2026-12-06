"use client";

import {
  PROJECT_MESSAGES,
  type AvailableGitRepository,
  type Project,
  type Repository,
} from "@issue-pilot/contracts";
import { formatMissingSections } from "@issue-pilot/domain";
import { AlertCircle, Check, FolderGit2, Plug, Plus } from "lucide-react";
import Link from "next/link";
import { useEffect, useState, useTransition, type FormEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { ToastProvider, useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import {
  createProjectAction,
  linkRepositoryAction,
  listAvailableRepositoriesAction,
  revalidateClaudeMdAction,
  setArchivedAction,
  unlinkRepositoryAction,
  updateProjectAction,
  type ActionResult,
} from "./actions";
import { ProjectProfileSection } from "./project-profile";

// Textos da spec (specs/features/003-projetos-repositorios/spec.md › Textos da interface) e do mockup aprovado
// (design/telas/projetos.html).
const KEY_HELP =
  "A chave que aparece antes do número das tarefas no Jira, por exemplo PAG em PAG-42.";
const DATE_FORMAT = new Intl.DateTimeFormat("pt-BR", {
  timeZone: "America/Sao_Paulo",
  dateStyle: "short",
  timeStyle: "short",
});

const inputClass =
  "h-9 w-full rounded-md border border-border bg-background px-2.5 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring aria-[invalid=true]:border-danger";

interface Props {
  projects: Project[];
  /** `projects.manage` no tenant inteiro (criar projeto). */
  canCreate: boolean;
  /** Projetos em que o usuário tem `projects.manage` (no tenant ou no próprio projeto). */
  manageableProjectIds: string[];
}

export function ProjectsScreen(props: Props) {
  return (
    <ToastProvider>
      <Screen {...props} />
    </ToastProvider>
  );
}

type ProjectDialog = { mode: "new" } | { mode: "edit"; project: Project } | null;

function Screen({ projects, canCreate, manageableProjectIds }: Props) {
  const toast = useToast();
  const [error, setError] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [projectDialog, setProjectDialog] = useState<ProjectDialog>(null);
  const [linkTo, setLinkTo] = useState<Project | null>(null);
  const [unlink, setUnlink] = useState<{ repository: Repository; project: Project } | null>(null);
  const [, startTransition] = useTransition();

  const visible = projects.filter((p) => showArchived || !p.archived);
  const canManage = (project: Project) => manageableProjectIds.includes(project.id);
  const projectName = (id: string | null | undefined) => projects.find((p) => p.id === id)?.name;

  /** Erros de ações da lista aparecem no alerta do topo; sucesso limpa o alerta e mostra o aviso. */
  const run = (action: () => Promise<ActionResult>, success: string) =>
    startTransition(async () => {
      const result = await action();
      setError(result.ok ? null : result.message);
      if (result.ok) toast(success);
    });

  return (
    <div>
      <div className="mb-5 flex flex-col items-stretch gap-4 sm:flex-row sm:items-center sm:justify-between">
        <h1 className="text-xl font-semibold">Projetos e repositórios</h1>
        {canCreate && (
          <Button onClick={() => setProjectDialog({ mode: "new" })}>
            <Plus aria-hidden />
            Novo projeto
          </Button>
        )}
      </div>

      {error && <Alert>{error}</Alert>}

      {projects.length === 0 ? (
        <div className="rounded-lg border border-border px-4 py-10 text-center text-muted-foreground">
          <FolderGit2 className="mx-auto mb-2 size-7" aria-hidden />
          <div>Nenhum projeto ainda. Crie o primeiro para vincular os repositórios do GitHub.</div>
          {canCreate && (
            <Button className="mt-3" onClick={() => setProjectDialog({ mode: "new" })}>
              <Plus aria-hidden />
              Novo projeto
            </Button>
          )}
        </div>
      ) : (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-3 text-sm">
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={showArchived}
                onChange={(e) => setShowArchived(e.target.checked)}
              />
              Mostrar arquivados
            </label>
            <span className="text-muted-foreground">
              Selos do CLAUDE.md: lidos no commit mais recente do branch padrão e atualizados a cada
              push.
            </span>
          </div>

          {visible.map((project) => (
            <ProjectCard
              key={project.id}
              project={project}
              manage={canManage(project)}
              onLink={() => setLinkTo(project)}
              onEdit={() => setProjectDialog({ mode: "edit", project })}
              onUnarchive={() =>
                run(
                  () => setArchivedAction(project.id, project.name, false),
                  "Projeto desarquivado.",
                )
              }
              onRevalidate={(repository) =>
                run(() => revalidateClaudeMdAction(repository.id), "CLAUDE.md verificado.")
              }
              onUnlink={(repository) => setUnlink({ repository, project })}
            />
          ))}
        </>
      )}

      <ProjectFormDialog
        state={projectDialog}
        onClose={() => setProjectDialog(null)}
        onArchive={(project) => {
          setProjectDialog(null);
          run(() => setArchivedAction(project.id, project.name, true), "Projeto arquivado.");
        }}
      />
      <LinkDialog project={linkTo} projectName={projectName} onClose={() => setLinkTo(null)} />
      <UnlinkDialog
        target={unlink}
        onClose={() => setUnlink(null)}
        onConfirm={(repository) => {
          setUnlink(null);
          run(() => unlinkRepositoryAction(repository.id), "Repositório desvinculado.");
        }}
      />
    </div>
  );
}

function ProjectCard({
  project,
  manage,
  onLink,
  onEdit,
  onUnarchive,
  onRevalidate,
  onUnlink,
}: {
  project: Project;
  manage: boolean;
  onLink: () => void;
  onEdit: () => void;
  onUnarchive: () => void;
  onRevalidate: (repository: Repository) => void;
  onUnlink: (repository: Repository) => void;
}) {
  const repositories = project.repositories ?? [];
  return (
    <section
      aria-label={project.name}
      className={cn("mb-6 rounded-lg border border-border", project.archived && "opacity-75")}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3.5">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-[15px] font-semibold">{project.name}</h2>
          {project.issueTrackerProjectKey ? (
            <span
              title="Chave do Jira"
              className="rounded-sm border border-border px-1.5 font-mono text-xs text-muted-foreground"
            >
              {project.issueTrackerProjectKey}
            </span>
          ) : (
            <span className="text-sm text-muted-foreground">Sem chave do Jira</span>
          )}
          {project.archived && (
            <span className="rounded-full border border-border px-2 text-xs">Arquivado</span>
          )}
        </div>
        {manage && (
          <div className="flex gap-1">
            {project.archived ? (
              <Button size="sm" variant="outline" onClick={onUnarchive}>
                Desarquivar
              </Button>
            ) : (
              <>
                <Button size="sm" variant="outline" onClick={onLink}>
                  Vincular repositório
                </Button>
                <Button size="sm" variant="ghost" onClick={onEdit}>
                  Editar
                </Button>
              </>
            )}
          </div>
        )}
      </div>

      {repositories.length === 0 ? (
        <div className="px-4 py-5 text-center text-muted-foreground">
          Nenhum repositório vinculado.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="text-left text-xs text-muted-foreground">
                <th className="px-4 py-2.5 font-medium">Repositório</th>
                <th className="hidden px-4 py-2.5 font-medium sm:table-cell">Branch padrão</th>
                <th className="px-4 py-2.5 font-medium">CLAUDE.md</th>
                <th className="hidden px-4 py-2.5 font-medium sm:table-cell">Verificado em</th>
                <th className="px-4 py-2.5">
                  <span className="sr-only">Ações</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {repositories.map((repository) => (
                <tr key={repository.id} className="border-t border-border align-middle">
                  <td className="px-4 py-2.5 font-mono text-xs">{repository.fullName}</td>
                  <td className="hidden px-4 py-2.5 font-mono text-xs sm:table-cell">
                    {repository.defaultBranch}
                  </td>
                  <td className="px-4 py-2.5">
                    <ClaudeMdSeal repository={repository} />
                  </td>
                  <td className="hidden px-4 py-2.5 text-muted-foreground sm:table-cell">
                    {repository.claudeMd.checkedAt ? (
                      <>
                        {DATE_FORMAT.format(new Date(repository.claudeMd.checkedAt))}
                        {repository.claudeMd.commitSha && (
                          <>
                            {" · "}
                            <span className="font-mono text-xs">
                              {repository.claudeMd.commitSha.slice(0, 7)}
                            </span>
                          </>
                        )}
                      </>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className="px-4 py-2.5">
                    {!project.archived && (
                      <div className="flex justify-end gap-1">
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={`Revalidar o CLAUDE.md de ${repository.fullName}`}
                          onClick={() => onRevalidate(repository)}
                        >
                          Revalidar
                        </Button>
                        {manage && (
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={`Desvincular ${repository.fullName}`}
                            onClick={() => onUnlink(repository)}
                          >
                            Desvincular
                          </Button>
                        )}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {project.archived && (
        <p className="px-4 pb-3 text-xs text-muted-foreground">
          Projeto arquivado: os repositórios continuam vinculados
          {project.issueTrackerProjectKey
            ? ` e o Jira deixa de enviar eventos das tarefas ${project.issueTrackerProjectKey}.`
            : "."}
        </p>
      )}
      <ProjectProfileSection project={project} manage={manage} />
    </section>
  );
}

// Verde e âmbar não têm contraste para texto no tema claro: a cor fica na borda e no ícone (como os status de
// Integrações); o vermelho do "ausente" tem contraste e segue o mockup.
const sealClass = "inline-flex items-center gap-1.5 rounded-full border px-2 text-xs font-medium";

function ClaudeMdSeal({ repository }: { repository: Repository }) {
  const { status, missingSections = [] } = repository.claudeMd;
  if (status === "valid") {
    return (
      <span className={cn(sealClass, "border-success")}>
        <Check className="size-3 shrink-0 text-success" aria-hidden />
        CLAUDE.md válido
      </span>
    );
  }
  if (status === "missing") {
    return (
      <>
        <span className={cn(sealClass, "border-danger text-danger")}>
          <AlertCircle className="size-3" aria-hidden />
          CLAUDE.md ausente
        </span>
        <span className="mt-1 block text-xs text-danger">
          Pendência bloqueante: tarefas deste repositório não avançam até o CLAUDE.md existir.
        </span>
      </>
    );
  }
  if (status === "invalid") {
    return (
      <span className={cn(sealClass, "border-warning")}>
        <AlertCircle className="size-3 shrink-0 text-warning" aria-hidden />
        {`CLAUDE.md incompleto: faltam ${formatMissingSections(missingSections)}`}
      </span>
    );
  }
  return (
    <span className={cn(sealClass, "border-border text-muted-foreground")}>
      CLAUDE.md não verificado
    </span>
  );
}

function ProjectFormDialog({
  state,
  onClose,
  onArchive,
}: {
  state: ProjectDialog;
  onClose: () => void;
  onArchive: (project: Project) => void;
}) {
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  const [failure, setFailure] = useState<{ message: string; field?: string } | null>(null);
  const editing = state?.mode === "edit" ? state.project : null;

  useEffect(() => setFailure(null), [state]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const input = {
      name: String(form.get("name") ?? ""),
      key: String(form.get("key") ?? "").toUpperCase(),
    };
    startTransition(async () => {
      const result = editing
        ? await updateProjectAction(editing.id, input)
        : await createProjectAction(input);
      if (result.ok) {
        toast(editing ? "Projeto atualizado." : PROJECT_MESSAGES.created);
        onClose();
      } else {
        setFailure({ message: result.message, field: result.field });
      }
    });
  }

  const nameError = failure?.field === "name" ? failure.message : null;
  const keyError = failure?.field === "issueTrackerProjectKey" ? failure.message : null;
  const formError = failure && !nameError && !keyError ? failure.message : null;

  return (
    <Dialog open={state !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent title={editing ? "Editar projeto" : "Novo projeto"}>
        <form noValidate onSubmit={submit}>
          <div className="px-5 py-4">
            {formError && <Alert>{formError}</Alert>}
            <div className="mb-4 flex flex-col gap-1.5">
              <label htmlFor="project-name" className="text-sm font-medium">
                Nome
              </label>
              <input
                id="project-name"
                name="name"
                type="text"
                autoComplete="off"
                defaultValue={editing?.name}
                aria-invalid={Boolean(nameError)}
                aria-describedby={nameError ? "project-name-erro" : undefined}
                className={inputClass}
              />
              {nameError && <FieldError id="project-name-erro">{nameError}</FieldError>}
            </div>
            <div className="mb-2 flex flex-col gap-1.5">
              <label htmlFor="project-key" className="text-sm font-medium">
                Chave do Jira <span className="font-normal text-muted-foreground">(opcional)</span>
              </label>
              <input
                id="project-key"
                name="key"
                type="text"
                autoComplete="off"
                placeholder="PAG"
                defaultValue={editing?.issueTrackerProjectKey ?? ""}
                aria-invalid={Boolean(keyError)}
                aria-describedby={keyError ? "project-key-erro" : "project-key-ajuda"}
                className={cn(inputClass, "font-mono uppercase")}
              />
              <span id="project-key-ajuda" className="text-xs text-muted-foreground">
                {KEY_HELP}
              </span>
              {keyError && <FieldError id="project-key-erro">{keyError}</FieldError>}
            </div>
            {editing && (
              <div className="mt-4 rounded-md border border-l-4 border-border border-l-primary px-4 py-3">
                <div className="text-sm font-medium">Arquivar projeto</div>
                <div className="text-xs text-muted-foreground">
                  O projeto sai da lista e o Jira deixa de enviar eventos das tarefas
                  {editing.issueTrackerProjectKey ? ` ${editing.issueTrackerProjectKey}` : ""}. Os
                  repositórios continuam vinculados; dá para desarquivar depois.
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  className="mt-2"
                  onClick={() => onArchive(editing)}
                >
                  Arquivar
                </Button>
              </div>
            )}
          </div>
          <div className="flex justify-end gap-2 px-5 pb-5">
            <DialogClose asChild>
              <Button variant="outline">Cancelar</Button>
            </DialogClose>
            <Button type="submit" disabled={pending}>
              {editing ? "Salvar" : "Criar projeto"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

type Available =
  | { kind: "loading" }
  | { kind: "ok"; data: AvailableGitRepository[] }
  | { kind: "no-github" }
  | { kind: "error"; message: string };

function LinkDialog({
  project,
  projectName,
  onClose,
}: {
  project: Project | null;
  projectName: (id: string | null | undefined) => string | undefined;
  onClose: () => void;
}) {
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  const [available, setAvailable] = useState<Available>({ kind: "loading" });
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    if (!project) return;
    setAvailable({ kind: "loading" });
    setQuery("");
    setSelected(null);
    setFailure(null);
    let cancelled = false;
    void listAvailableRepositoriesAction().then((result) => {
      if (cancelled) return;
      if (result.ok) setAvailable({ kind: "ok", data: result.data });
      else if (result.message === PROJECT_MESSAGES.githubNotConnected)
        setAvailable({ kind: "no-github" });
      else setAvailable({ kind: "error", message: result.message });
    });
    return () => {
      cancelled = true;
    };
  }, [project]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!project || !selected) return;
    startTransition(async () => {
      const result = await linkRepositoryAction(project.id, selected);
      if (result.ok) {
        toast("Repositório vinculado.");
        onClose();
      } else {
        setFailure(result.message);
      }
    });
  }

  const repositories =
    available.kind === "ok"
      ? available.data.filter((r) =>
          (r.fullName ?? "").toLowerCase().includes(query.trim().toLowerCase()),
        )
      : [];

  return (
    <Dialog open={project !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title="Vincular repositório"
        description={project ? `Projeto ${project.name}` : undefined}
        className="w-[min(560px,calc(100%-2rem))]"
      >
        <form noValidate onSubmit={submit}>
          <div className="px-5 py-4" aria-busy={available.kind === "loading"}>
            {available.kind === "no-github" ? (
              <div
                role="status"
                className="flex items-start gap-2 rounded-md border border-l-4 border-border border-l-primary px-4 py-3 text-sm"
              >
                <Plug className="mt-0.5 size-4 text-primary" aria-hidden />
                <div>
                  <div>{PROJECT_MESSAGES.githubNotConnected}</div>
                  <Link href="/integracoes" className="text-primary underline">
                    Integrações
                  </Link>
                </div>
              </div>
            ) : (
              <>
                {failure && <Alert>{failure}</Alert>}
                {available.kind === "error" && <Alert>{available.message}</Alert>}
                <input
                  type="search"
                  aria-label="Buscar repositório"
                  placeholder="Buscar repositório"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  className={cn(inputClass, "mb-3")}
                />
                <div
                  role="radiogroup"
                  aria-label="Repositórios do GitHub"
                  className="max-h-72 overflow-auto rounded-md border border-border"
                >
                  {repositories.map((repository) => {
                    const linkedTo = projectName(repository.linkedProjectId);
                    return (
                      <label
                        key={repository.externalId}
                        className="flex items-center gap-2.5 border-b border-border px-3 py-2 text-sm last:border-b-0"
                      >
                        <input
                          type="radio"
                          name="repository"
                          value={repository.externalId}
                          checked={selected === repository.externalId}
                          onChange={() => setSelected(repository.externalId ?? null)}
                        />
                        <span className="font-mono text-xs">{repository.fullName}</span>
                        <small className="ml-auto whitespace-nowrap text-muted-foreground">
                          {repository.linkedProjectId
                            ? `Vinculado a ${linkedTo ?? "outro projeto"}`
                            : repository.defaultBranch}
                        </small>
                      </label>
                    );
                  })}
                </div>
                <p className="mt-3 text-xs text-muted-foreground">
                  Só aparecem os repositórios que o GitHub App do Issue-Pilot pode acessar.
                </p>
              </>
            )}
          </div>
          <div className="flex justify-end gap-2 px-5 pb-5">
            <DialogClose asChild>
              <Button variant="outline">Cancelar</Button>
            </DialogClose>
            {available.kind !== "no-github" && (
              <Button type="submit" disabled={pending || !selected}>
                Vincular
              </Button>
            )}
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function UnlinkDialog({
  target,
  onClose,
  onConfirm,
}: {
  target: { repository: Repository; project: Project } | null;
  onClose: () => void;
  onConfirm: (repository: Repository) => void;
}) {
  return (
    <Dialog open={target !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={target ? `Desvincular ${target.repository.fullName}?` : "Desvincular"}
        description={
          target
            ? `O repositório deixa de ser usado pelo projeto ${target.project.name}. Você pode vinculá-lo de novo depois.`
            : undefined
        }
      >
        <div className="flex justify-end gap-2 px-5 py-5">
          <DialogClose asChild>
            <Button variant="outline">Cancelar</Button>
          </DialogClose>
          <Button variant="destructive" onClick={() => target && onConfirm(target.repository)}>
            Desvincular
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Alert({ children }: { children: ReactNode }) {
  return (
    <div
      role="alert"
      className="mb-4 flex items-start gap-2 rounded-md border border-l-4 border-border border-l-danger px-4 py-3 text-sm"
    >
      <AlertCircle className="mt-0.5 size-4 text-danger" aria-hidden />
      <div>{children}</div>
    </div>
  );
}

function FieldError({ id, children }: { id: string; children: ReactNode }) {
  return (
    <span id={id} className="flex items-center gap-1 text-xs text-danger">
      <AlertCircle className="size-3" aria-hidden />
      {children}
    </span>
  );
}
