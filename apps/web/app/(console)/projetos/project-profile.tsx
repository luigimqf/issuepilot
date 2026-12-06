"use client";

import {
  PROFILE_MESSAGES,
  PROJECT_PROFILE_LIMITS,
  type Project,
  type ProjectProfile,
  type Repository,
  type RepositoryProfile,
} from "@issue-pilot/contracts";
import { ChevronRight } from "lucide-react";
import { useCallback, useEffect, useId, useState, useTransition, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { Alert, inputClass, Notice, textareaClass } from "@/components/ui/form";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import {
  loadProjectProfilesAction,
  resetRepositoryProfileAction,
  saveProjectProfileAction,
  saveRepositoryProfileAction,
  type ProjectProfiles,
} from "./actions";

// Seção "Perfil do projeto" da tela Projetos (RF-007, feature 004; mockup design/telas/projetos.html).
// O perfil do projeto vale para os repositórios sem perfil próprio; um repositório com stack diferente pode
// ter o próprio perfil técnico, que substitui o do projeto por inteiro (adendo de 2026-12-06).

const NOT_INFORMED = "Não informado";
const dialogClass = "max-h-[calc(100vh-2rem)] w-[min(680px,calc(100%-2rem))] overflow-y-auto";

type FieldName = keyof ProjectProfile;
interface FieldSpec {
  name: FieldName;
  label: string;
  /** Texto longo (textarea) ou comando/convenção de uma linha. */
  long?: boolean;
  mono?: boolean;
  help?: string;
}

const TECHNICAL: FieldSpec[] = [
  { name: "stack", label: "Stack", long: true },
  { name: "testCommand", label: "Comando de teste", mono: true },
  { name: "lintCommand", label: "Comando de lint", mono: true },
  { name: "typecheckCommand", label: "Comando de typecheck", mono: true },
  { name: "buildCommand", label: "Comando de build", mono: true },
];
const CONVENTIONS: FieldSpec[] = [
  { name: "branchConvention", label: "Convenção de branch", mono: true },
  { name: "commitConvention", label: "Convenção de commit" },
  { name: "prConvention", label: "Convenção de PR", long: true },
];
const PROJECT_FIELDS = [...TECHNICAL, ...CONVENTIONS];
const STACK_HELP = "Linguagem, framework e o que mais a IA precisa saber sobre a base de código.";
const COMMANDS_HELP = "Os comandos são rodados na raiz do repositório, na máquina do dev.";
const PR_HELP =
  "O que é próprio deste projeto. O padrão de PR da empresa fica em Perfil da empresa.";

type Loaded =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "ok"; data: ProjectProfiles }
  | { kind: "error"; message: string };

export function ProjectProfileSection({ project, manage }: { project: Project; manage: boolean }) {
  const toast = useToast();
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState<Loaded>({ kind: "idle" });
  const [editing, setEditing] = useState(false);
  const [repository, setRepository] = useState<Repository | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [, startTransition] = useTransition();
  const repositories = project.repositories ?? [];
  // Projeto arquivado mostra o perfil, sem as ações (a API aceita; a tela esconde).
  const canEdit = manage && !project.archived;
  const repositoryIds = repositories.map((r) => r.id).join(",");

  const load = useCallback(async () => {
    const result = await loadProjectProfilesAction(
      project.id,
      repositoryIds ? repositoryIds.split(",") : [],
    );
    setLoaded(
      result.ok ? { kind: "ok", data: result.data } : { kind: "error", message: result.message },
    );
  }, [project.id, repositoryIds]);

  // Carrega ao abrir e de novo quando os repositórios do projeto mudam (vínculo ou desvínculo).
  useEffect(() => {
    if (!open) return;
    setLoaded((current) => (current.kind === "ok" ? current : { kind: "loading" }));
    void load();
  }, [open, load]);

  const resetToProjectProfile = (target: Repository) =>
    startTransition(async () => {
      const result = await resetRepositoryProfileAction(target.id);
      setError(result.ok ? null : result.message);
      if (result.ok) {
        await load();
        toast(PROFILE_MESSAGES.repositoryReset);
      }
    });

  const profile = loaded.kind === "ok" ? loaded.data.project : null;
  const empty = profile !== null && PROJECT_FIELDS.every((field) => !profile[field.name]);

  return (
    <div className="border-t border-border">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center gap-2 px-4 py-2.5 text-left text-sm font-medium hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
      >
        <ChevronRight
          className={cn("size-4 transition-transform", open && "rotate-90")}
          aria-hidden
        />
        Perfil do projeto
      </button>
      {open && (
        <div id={panelId} className="px-4 pb-4" aria-busy={loaded.kind === "loading"}>
          {error && <Alert>{error}</Alert>}
          {loaded.kind === "error" && <Alert>{loaded.message}</Alert>}
          {loaded.kind === "loading" && (
            <p className="text-sm text-muted-foreground">Carregando…</p>
          )}
          {profile && (
            <>
              {empty ? (
                <p className="mb-3 text-sm text-muted-foreground">
                  Nenhuma informação ainda. Informe a stack, os comandos e as convenções para que
                  entrem nas specs deste projeto.
                </p>
              ) : (
                <dl className="mb-3 grid grid-cols-[minmax(140px,max-content)_1fr] gap-x-4 gap-y-1 text-sm">
                  {PROJECT_FIELDS.map((field) => (
                    <div key={field.name} className="contents">
                      <dt className="font-medium">{field.label}</dt>
                      <dd
                        className={cn(
                          "whitespace-pre-wrap text-muted-foreground",
                          field.mono && profile[field.name] && "font-mono text-xs leading-5",
                        )}
                      >
                        {profile[field.name] || NOT_INFORMED}
                      </dd>
                    </div>
                  ))}
                </dl>
              )}
              {canEdit && (
                <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
                  Editar perfil
                </Button>
              )}
              {project.archived && manage && (
                <p className="text-xs text-muted-foreground">
                  Desarquive o projeto para editar o perfil.
                </p>
              )}

              {repositories.length > 0 && loaded.kind === "ok" && (
                <>
                  <h3 className="mt-5 mb-1 text-[13px] font-semibold">Repositórios</h3>
                  <p className="mb-2 text-xs text-muted-foreground">
                    Um repositório com stack diferente pode ter o próprio perfil. Ele substitui a
                    stack e os comandos do projeto por inteiro; as convenções continuam as do
                    projeto.
                  </p>
                  <ul className="rounded-md border border-border">
                    {repositories.map((item) => (
                      <RepositoryItem
                        key={item.id}
                        repository={item}
                        profile={loaded.data.repositories[item.id]}
                        canEdit={canEdit}
                        onEdit={() => setRepository(item)}
                        onUseProject={() => resetToProjectProfile(item)}
                      />
                    ))}
                  </ul>
                </>
              )}
            </>
          )}
        </div>
      )}

      <ProfileDialog
        open={editing}
        title="Perfil do projeto"
        description={`Projeto ${project.name}`}
        fields={PROJECT_FIELDS}
        values={profile}
        onClose={() => setEditing(false)}
        onSave={async (values) => {
          const result = await saveProjectProfileAction(project.id, values);
          if (result.ok) {
            await load();
            toast(PROFILE_MESSAGES.projectSaved);
          }
          return result;
        }}
      />
      <ProfileDialog
        open={repository !== null}
        title="Perfil do repositório"
        description={repository ? `${repository.fullName} · Projeto ${project.name}` : undefined}
        notice="Este perfil substitui a stack e os comandos do projeto neste repositório. O que ficar em branco aqui não é preenchido com o valor do projeto."
        fields={TECHNICAL}
        // Ao personalizar, o formulário começa com os valores que valem hoje (os do projeto).
        values={repository && loaded.kind === "ok" ? loaded.data.repositories[repository.id] : null}
        onClose={() => setRepository(null)}
        onSave={async (values) => {
          const result = await saveRepositoryProfileAction(repository!.id, {
            stack: values.stack,
            testCommand: values.testCommand,
            lintCommand: values.lintCommand,
            typecheckCommand: values.typecheckCommand,
            buildCommand: values.buildCommand,
          });
          if (result.ok) {
            await load();
            toast(PROFILE_MESSAGES.repositorySaved);
          }
          return result;
        }}
      />
    </div>
  );
}

function RepositoryItem({
  repository,
  profile,
  canEdit,
  onEdit,
  onUseProject,
}: {
  repository: Repository;
  profile: RepositoryProfile | undefined;
  canEdit: boolean;
  onEdit: () => void;
  onUseProject: () => void;
}) {
  const own = profile?.source === "repository";
  const summary = profile
    ? [
        profile.stack,
        ...TECHNICAL.slice(1).map((field) =>
          profile[field.name as keyof RepositoryProfile]
            ? `${field.label.replace("Comando de ", "")} ${profile[field.name as keyof RepositoryProfile]}`
            : null,
        ),
      ].filter(Boolean)
    : [];
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-3 py-2 text-sm last:border-b-0">
      <div className="min-w-0">
        <span className="font-mono text-xs">{repository.fullName}</span>{" "}
        <span className="inline-flex items-center gap-1 rounded-full border border-border px-2 text-xs">
          {own && <span className="size-2 rounded-full bg-success" aria-hidden />}
          {own ? "Perfil próprio" : "Usa o perfil do projeto"}
        </span>
        {own && (
          <div className="mt-1 text-xs text-muted-foreground">
            {summary.length > 0 ? summary.join(" · ") : "Nenhuma informação ainda."}
          </div>
        )}
      </div>
      {canEdit && (
        <div className="flex gap-1">
          {own ? (
            <>
              <Button
                size="sm"
                variant="ghost"
                aria-label={`Editar o perfil de ${repository.fullName}`}
                onClick={onEdit}
              >
                Editar
              </Button>
              <Button
                size="sm"
                variant="ghost"
                aria-label={`Usar o perfil do projeto em ${repository.fullName}`}
                onClick={onUseProject}
              >
                Usar o perfil do projeto
              </Button>
            </>
          ) : (
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Personalizar perfil de ${repository.fullName}`}
              onClick={onEdit}
            >
              Personalizar perfil
            </Button>
          )}
        </div>
      )}
    </li>
  );
}

type SaveResult = { ok: true } | { ok: false; message: string };

function ProfileDialog({
  open,
  title,
  description,
  notice,
  fields,
  values,
  onClose,
  onSave,
}: {
  open: boolean;
  title: string;
  description?: string;
  notice?: string;
  fields: FieldSpec[];
  values: Partial<ProjectProfile> | null | undefined;
  onClose: () => void;
  onSave: (values: ProjectProfile) => Promise<SaveResult>;
}) {
  const id = useId();
  const [pending, startTransition] = useTransition();
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => setFailure(null), [open]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const read = (name: FieldName) => (form.has(name) ? String(form.get(name)) : null);
    const input: ProjectProfile = {
      stack: read("stack"),
      testCommand: read("testCommand"),
      lintCommand: read("lintCommand"),
      typecheckCommand: read("typecheckCommand"),
      buildCommand: read("buildCommand"),
      branchConvention: read("branchConvention"),
      commitConvention: read("commitConvention"),
      prConvention: read("prConvention"),
    };
    startTransition(async () => {
      const result = await onSave(input);
      if (result.ok) onClose();
      else setFailure(result.message);
    });
  }

  const help: Partial<Record<FieldName, string>> = {
    stack: STACK_HELP,
    buildCommand: COMMANDS_HELP,
    ...(fields.length > TECHNICAL.length ? { prConvention: PR_HELP } : {}),
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent title={title} description={description} className={dialogClass}>
        <form noValidate onSubmit={submit}>
          <div className="px-5 py-4">
            {failure && <Alert>{failure}</Alert>}
            {notice && <Notice>{notice}</Notice>}
            <div className="grid gap-x-4 sm:grid-cols-2">
              {fields.map((field) => {
                const fieldId = `${id}-${field.name}`;
                const limit = field.long
                  ? PROJECT_PROFILE_LIMITS.long
                  : PROJECT_PROFILE_LIMITS.short;
                return (
                  <div
                    key={field.name}
                    className={cn("mb-4 flex flex-col gap-1.5", field.long && "sm:col-span-2")}
                  >
                    <label htmlFor={fieldId} className="text-sm font-medium">
                      {field.label}
                    </label>
                    {field.long ? (
                      <textarea
                        id={fieldId}
                        name={field.name}
                        rows={2}
                        maxLength={limit}
                        defaultValue={values?.[field.name] ?? ""}
                        aria-describedby={help[field.name] ? `${fieldId}-ajuda` : undefined}
                        className={textareaClass}
                      />
                    ) : (
                      <input
                        id={fieldId}
                        name={field.name}
                        type="text"
                        autoComplete="off"
                        maxLength={limit}
                        defaultValue={values?.[field.name] ?? ""}
                        aria-describedby={help[field.name] ? `${fieldId}-ajuda` : undefined}
                        className={cn(inputClass, field.mono && "font-mono")}
                      />
                    )}
                    {help[field.name] && (
                      <span id={`${fieldId}-ajuda`} className="text-xs text-muted-foreground">
                        {help[field.name]}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
          <div className="flex justify-end gap-2 px-5 pb-5">
            <DialogClose asChild>
              <Button variant="outline">Cancelar</Button>
            </DialogClose>
            <Button type="submit" disabled={pending}>
              Salvar perfil
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
