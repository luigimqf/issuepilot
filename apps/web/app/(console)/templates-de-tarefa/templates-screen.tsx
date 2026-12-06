"use client";

import {
  ISSUE_TEMPLATE_LIMITS,
  ISSUE_TEMPLATE_MESSAGES,
  ISSUE_TYPE_LABELS,
  ISSUE_TYPES,
  type IssueTemplate,
  type IssueTemplateField,
  type IssueType,
} from "@issue-pilot/contracts";
import { renderIssueTemplateModel } from "@issue-pilot/domain";
import { Copy, FileText, Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useRef, useState, useTransition, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { Alert, FieldError, inputClass, Notice } from "@/components/ui/form";
import { ToastProvider, useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import {
  createTemplateAction,
  removeTemplateAction,
  updateTemplateAction,
  type ActionResult,
} from "./actions";
import { suggestFieldKey } from "./field-key";

// Textos da spec (specs/features/004-perfil-empresa-templates/spec.md › Textos da interface) e do mockup
// aprovado (design/telas/templates-de-tarefa.html).
const HELP =
  "Defina o que o PO precisa preencher em cada tipo de tarefa. Campos obrigatórios entram na Definition of Ready.";
const TENANT_SCOPE = "Padrão da empresa";

export interface ScopeProject {
  id: string;
  name: string;
}

interface Props {
  /** Sem projeto: o padrão da empresa. Com projeto: o efetivo por tipo (`projectId` nulo = herdado). */
  templates: IssueTemplate[];
  projects: ScopeProject[];
  /** Nulo = padrão da empresa. */
  scope: ScopeProject | null;
  /** `issue_templates.manage` no escopo mostrado. */
  canManageScope: boolean;
  managesSomeProject: boolean;
}

export function TemplatesScreen(props: Props) {
  return (
    <ToastProvider>
      <Screen {...props} />
    </ToastProvider>
  );
}

type Editor =
  | { mode: "new"; issueType: IssueType; fields: IssueTemplateField[] }
  | { mode: "edit"; template: IssueTemplate }
  | null;

function Screen({ templates, projects, scope, canManageScope, managesSomeProject }: Props) {
  const toast = useToast();
  const router = useRouter();
  const scopeId = useId();
  const [error, setError] = useState<string | null>(null);
  const [editor, setEditor] = useState<Editor>(null);
  const [removing, setRemoving] = useState<IssueTemplate | null>(null);
  const [, startTransition] = useTransition();

  const scopeLabel = scope ? `Projeto ${scope.name}` : TENANT_SCOPE;
  const missingTypes = ISSUE_TYPES.filter((type) => !templates.some((t) => t.issueType === type));
  /** No escopo de um projeto, o template com `projectId` nulo é o herdado do padrão da empresa. */
  const inherited = (template: IssueTemplate) => scope !== null && !template.projectId;

  const openNew = (issueType?: IssueType, fields: IssueTemplateField[] = []) =>
    setEditor({ mode: "new", issueType: issueType ?? missingTypes[0] ?? ISSUE_TYPES[0], fields });

  async function copyModel(template: IssueTemplate) {
    try {
      await navigator.clipboard.writeText(renderIssueTemplateModel(template.fields));
      setError(null);
      toast(ISSUE_TEMPLATE_MESSAGES.modelCopied);
    } catch {
      setError("Não foi possível copiar o modelo. Verifique a permissão da área de transferência.");
    }
  }

  const remove = (template: IssueTemplate) =>
    startTransition(async () => {
      const result = await removeTemplateAction(template.id);
      setRemoving(null);
      setError(result.ok ? null : result.message);
      if (result.ok) toast("Template removido.");
    });

  return (
    <div>
      <div className="mb-5 flex flex-col items-stretch gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold">Templates de tarefa</h1>
          <p className="mt-1 text-sm text-muted-foreground">{HELP}</p>
        </div>
        {canManageScope && (
          <Button onClick={() => openNew()}>
            <Plus aria-hidden />
            Novo template
          </Button>
        )}
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-3 text-sm">
        <label htmlFor={scopeId} className="font-medium">
          Escopo
        </label>
        <select
          id={scopeId}
          value={scope?.id ?? ""}
          onChange={(e) =>
            router.push(
              e.target.value
                ? `/templates-de-tarefa?projeto=${e.target.value}`
                : "/templates-de-tarefa",
            )
          }
          className={cn(inputClass, "w-auto min-w-56")}
        >
          <option value="">{TENANT_SCOPE}</option>
          {projects.map((project) => (
            <option key={project.id} value={project.id}>
              Projeto {project.name}
            </option>
          ))}
        </select>
        <span className="text-muted-foreground">
          {scope
            ? "O projeto usa o padrão da empresa, a menos que tenha um template próprio para o tipo."
            : "Vale para todos os projetos que não têm um template próprio."}
        </span>
      </div>

      {error && <Alert>{error}</Alert>}
      {!scope && !canManageScope && managesSomeProject && (
        <Notice>
          Você pode consultar o padrão da empresa. Para alterar, escolha um projeto em que você
          gerencia os templates.
        </Notice>
      )}

      {templates.length === 0 ? (
        <div className="rounded-lg border border-border px-4 py-10 text-center text-muted-foreground">
          <FileText className="mx-auto mb-2 size-7" aria-hidden />
          <div>
            Nenhum template ainda. Crie o primeiro para dizer o que cada tipo de tarefa precisa
            trazer.
          </div>
          {canManageScope && (
            <Button className="mt-3" onClick={() => openNew()}>
              <Plus aria-hidden />
              Novo template
            </Button>
          )}
        </div>
      ) : (
        <>
          {templates.map((template) => (
            <TemplateCard
              key={template.id}
              template={template}
              scoped={scope !== null}
              inherited={inherited(template)}
              canManage={canManageScope}
              onCopy={() => void copyModel(template)}
              onEdit={() => setEditor({ mode: "edit", template })}
              onCustomize={() => openNew(template.issueType, template.fields)}
              onRemove={() => setRemoving(template)}
            />
          ))}
          {missingTypes.length > 0 && (
            <p className="text-sm text-muted-foreground">
              Ainda sem template neste escopo:{" "}
              {new Intl.ListFormat("pt-BR", { type: "conjunction" }).format(
                missingTypes.map((type) => ISSUE_TYPE_LABELS[type]),
              )}
              .
            </p>
          )}
        </>
      )}

      <EditorDialog
        state={editor}
        scope={scope}
        scopeLabel={scopeLabel}
        onClose={() => setEditor(null)}
      />
      <RemoveDialog
        template={removing}
        scope={scope}
        onClose={() => setRemoving(null)}
        onConfirm={remove}
      />
    </div>
  );
}

function TemplateCard({
  template,
  scoped,
  inherited,
  canManage,
  onCopy,
  onEdit,
  onCustomize,
  onRemove,
}: {
  template: IssueTemplate;
  scoped: boolean;
  inherited: boolean;
  canManage: boolean;
  onCopy: () => void;
  onEdit: () => void;
  onCustomize: () => void;
  onRemove: () => void;
}) {
  const badge = "inline-flex items-center gap-1 rounded-full border border-border px-2 text-xs";
  return (
    <section
      aria-label={ISSUE_TYPE_LABELS[template.issueType]}
      className="mb-6 rounded-lg border border-border"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3.5">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-[15px] font-semibold">{ISSUE_TYPE_LABELS[template.issueType]}</h2>
          <span className={badge}>Versão {template.version}</span>
          {scoped && (
            <span className={badge}>
              {!inherited && <span className="size-2 rounded-full bg-success" aria-hidden />}
              {inherited ? TENANT_SCOPE : "Próprio do projeto"}
            </span>
          )}
        </div>
        <div className="flex flex-wrap gap-1">
          <Button size="sm" variant="outline" onClick={onCopy}>
            <Copy aria-hidden />
            Copiar modelo
          </Button>
          {canManage &&
            (inherited ? (
              <Button size="sm" variant="ghost" onClick={onCustomize}>
                Personalizar neste projeto
              </Button>
            ) : (
              <>
                <Button size="sm" variant="ghost" onClick={onEdit}>
                  Editar
                </Button>
                <Button size="sm" variant="ghost" onClick={onRemove}>
                  {scoped ? "Usar o padrão da empresa" : "Remover"}
                </Button>
              </>
            ))}
        </div>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr className="text-left text-xs text-muted-foreground">
              <th className="px-4 py-2.5 font-medium">Campo</th>
              <th className="hidden px-4 py-2.5 font-medium sm:table-cell">Chave</th>
              <th className="px-4 py-2.5 font-medium">Obrigatório</th>
              <th className="hidden px-4 py-2.5 font-medium sm:table-cell">Ajuda</th>
            </tr>
          </thead>
          <tbody>
            {template.fields.map((field) => (
              <tr key={field.key} className="border-t border-border align-middle">
                <td className="px-4 py-2.5">{field.label}</td>
                <td className="hidden px-4 py-2.5 font-mono text-xs sm:table-cell">{field.key}</td>
                <td className="px-4 py-2.5">{field.required ? "Sim" : "Não"}</td>
                <td className="hidden px-4 py-2.5 text-muted-foreground sm:table-cell">
                  {field.help || "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

interface Row {
  id: number;
  label: string;
  key: string;
  /** A chave acompanha o rótulo até ser editada à mão. */
  keyTouched: boolean;
  required: boolean;
  help: string;
  example: string;
}

function EditorDialog({
  state,
  scope,
  scopeLabel,
  onClose,
}: {
  state: Editor;
  scope: ScopeProject | null;
  scopeLabel: string;
  onClose: () => void;
}) {
  return (
    <Dialog open={state !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={
          state?.mode === "edit"
            ? `Editar template de ${ISSUE_TYPE_LABELS[state.template.issueType]}`
            : "Novo template"
        }
        className="max-h-[calc(100vh-2rem)] w-[min(680px,calc(100%-2rem))] overflow-y-auto"
      >
        {/* O formulário nasce com o diálogo: cada abertura começa do estado pedido. */}
        {state && (
          <EditorForm state={state} scope={scope} scopeLabel={scopeLabel} onClose={onClose} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function EditorForm({
  state,
  scope,
  scopeLabel,
  onClose,
}: {
  state: NonNullable<Editor>;
  scope: ScopeProject | null;
  scopeLabel: string;
  onClose: () => void;
}) {
  const toast = useToast();
  const id = useId();
  const nextId = useRef(0);
  const [pending, startTransition] = useTransition();
  const editing = state.mode === "edit" ? state.template : null;
  const initial = state.mode === "edit" ? state.template : state;
  const [issueType, setIssueType] = useState<IssueType>(initial.issueType);
  const [rows, setRows] = useState<Row[]>(() =>
    initial.fields.map((field) => ({
      id: nextId.current++,
      label: field.label,
      key: field.key,
      keyTouched: true,
      required: field.required,
      help: field.help ?? "",
      example: field.example ?? "",
    })),
  );
  const [failure, setFailure] = useState<{ message: string; field?: string } | null>(null);

  const update = (rowId: number, patch: Partial<Row>) =>
    setRows((list) => list.map((row) => (row.id === rowId ? { ...row, ...patch } : row)));
  const move = (index: number, delta: number) =>
    setRows((list) => {
      const next = [...list];
      const [row] = next.splice(index, 1);
      next.splice(index + delta, 0, row!);
      return next;
    });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = {
      projectId: editing ? (editing.projectId ?? null) : (scope?.id ?? null),
      issueType,
      fields: rows.map((row) => ({
        key: row.key.trim(),
        label: row.label,
        required: row.required,
        help: row.help,
        example: row.example,
      })),
    };
    startTransition(async () => {
      const result: ActionResult = editing
        ? await updateTemplateAction(editing.id, input)
        : await createTemplateAction(input);
      if (result.ok) {
        toast(ISSUE_TEMPLATE_MESSAGES.saved);
        onClose();
      } else {
        setFailure({ message: result.message, field: result.field });
      }
    });
  }

  /** Erro que a API aponta num campo do template (`fields.<índice>.<propriedade>`). */
  const fieldError = (index: number, property: "key" | "label") =>
    failure?.field === `fields.${index}.${property}` ? failure.message : null;

  return (
    <form noValidate onSubmit={submit}>
      <div className="px-5 py-4">
        {failure && <Alert>{failure.message}</Alert>}
        <div className="grid gap-x-4 sm:grid-cols-2">
          <div className="mb-4 flex flex-col gap-1.5">
            <label htmlFor={`${id}-tipo`} className="text-sm font-medium">
              Tipo de tarefa
            </label>
            <select
              id={`${id}-tipo`}
              value={issueType}
              disabled={editing !== null}
              onChange={(e) => setIssueType(e.target.value as IssueType)}
              aria-describedby={editing ? `${id}-tipo-ajuda` : undefined}
              className={inputClass}
            >
              {ISSUE_TYPES.map((type) => (
                <option key={type} value={type}>
                  {ISSUE_TYPE_LABELS[type]}
                </option>
              ))}
            </select>
            {editing && (
              <span id={`${id}-tipo-ajuda`} className="text-xs text-muted-foreground">
                O tipo e o escopo não mudam depois de criado.
              </span>
            )}
          </div>
          <div className="mb-4 flex flex-col gap-1.5 text-sm">
            <span className="font-medium">Escopo</span>
            <div className="flex h-9 items-center">{scopeLabel}</div>
          </div>
        </div>

        {rows.length === 0 && (
          <div className="py-3 text-sm text-muted-foreground">Nenhum campo ainda.</div>
        )}
        {rows.map((row, index) => {
          const rowId = `${id}-${row.id}`;
          const keyError = fieldError(index, "key");
          const labelError = fieldError(index, "label");
          return (
            <fieldset
              key={row.id}
              className="mb-3.5 min-w-0 rounded-md border border-border px-3.5 pt-2 pb-3"
            >
              <legend className="px-1.5 text-[13px] font-semibold">Campo {index + 1}</legend>
              <div className="grid gap-x-4 sm:grid-cols-2">
                <div className="mb-3 flex flex-col gap-1.5">
                  <label htmlFor={`${rowId}-rotulo`} className="text-sm font-medium">
                    Rótulo
                  </label>
                  <input
                    id={`${rowId}-rotulo`}
                    type="text"
                    autoComplete="off"
                    maxLength={ISSUE_TEMPLATE_LIMITS.label}
                    value={row.label}
                    onChange={(e) =>
                      update(row.id, {
                        label: e.target.value,
                        ...(row.keyTouched ? {} : { key: suggestFieldKey(e.target.value) }),
                      })
                    }
                    aria-invalid={Boolean(labelError)}
                    aria-describedby={`${rowId}-rotulo-ajuda`}
                    className={inputClass}
                  />
                  {labelError ? (
                    <FieldError id={`${rowId}-rotulo-ajuda`}>{labelError}</FieldError>
                  ) : (
                    <span id={`${rowId}-rotulo-ajuda`} className="text-xs text-muted-foreground">
                      Vira o título da seção na descrição da tarefa.
                    </span>
                  )}
                </div>
                <div className="mb-3 flex flex-col gap-1.5">
                  <label htmlFor={`${rowId}-chave`} className="text-sm font-medium">
                    Chave
                  </label>
                  <input
                    id={`${rowId}-chave`}
                    type="text"
                    autoComplete="off"
                    maxLength={ISSUE_TEMPLATE_LIMITS.key}
                    value={row.key}
                    onChange={(e) => update(row.id, { key: e.target.value, keyTouched: true })}
                    aria-invalid={Boolean(keyError)}
                    aria-describedby={`${rowId}-chave-ajuda`}
                    className={cn(inputClass, "font-mono")}
                  />
                  {keyError ? (
                    <FieldError id={`${rowId}-chave-ajuda`}>{keyError}</FieldError>
                  ) : (
                    <span id={`${rowId}-chave-ajuda`} className="text-xs text-muted-foreground">
                      Sugerida a partir do rótulo. Letras minúsculas, números e _.
                    </span>
                  )}
                </div>
              </div>
              <label className="mb-3 inline-flex items-center gap-1.5 text-sm">
                <input
                  type="checkbox"
                  checked={row.required}
                  onChange={(e) => update(row.id, { required: e.target.checked })}
                />
                Obrigatório
              </label>
              <div className="grid gap-x-4 sm:grid-cols-2">
                <div className="mb-3 flex flex-col gap-1.5">
                  <label htmlFor={`${rowId}-ajuda`} className="text-sm font-medium">
                    Ajuda
                  </label>
                  <input
                    id={`${rowId}-ajuda`}
                    type="text"
                    autoComplete="off"
                    maxLength={ISSUE_TEMPLATE_LIMITS.help}
                    value={row.help}
                    onChange={(e) => update(row.id, { help: e.target.value })}
                    className={inputClass}
                  />
                </div>
                <div className="mb-3 flex flex-col gap-1.5">
                  <label htmlFor={`${rowId}-exemplo`} className="text-sm font-medium">
                    Exemplo
                  </label>
                  <input
                    id={`${rowId}-exemplo`}
                    type="text"
                    autoComplete="off"
                    maxLength={ISSUE_TEMPLATE_LIMITS.example}
                    value={row.example}
                    onChange={(e) => update(row.id, { example: e.target.value })}
                    className={inputClass}
                  />
                </div>
              </div>
              <div className="flex justify-end gap-1">
                {index > 0 && (
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`Subir o campo ${index + 1}`}
                    onClick={() => move(index, -1)}
                  >
                    Subir
                  </Button>
                )}
                {index < rows.length - 1 && (
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`Descer o campo ${index + 1}`}
                    onClick={() => move(index, 1)}
                  >
                    Descer
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`Remover campo ${index + 1}`}
                  onClick={() => setRows((list) => list.filter((r) => r.id !== row.id))}
                >
                  Remover campo
                </Button>
              </div>
            </fieldset>
          );
        })}

        <Button
          size="sm"
          variant="outline"
          disabled={rows.length >= ISSUE_TEMPLATE_LIMITS.fields}
          onClick={() =>
            setRows((list) => [
              ...list,
              {
                id: nextId.current++,
                label: "",
                key: "",
                keyTouched: false,
                required: false,
                help: "",
                example: "",
              },
            ])
          }
        >
          <Plus aria-hidden />
          Adicionar campo
        </Button>
        <p className="mt-2 text-xs text-muted-foreground">Até 50 campos por template.</p>
      </div>
      <div className="flex justify-end gap-2 px-5 pb-5">
        <DialogClose asChild>
          <Button variant="outline">Cancelar</Button>
        </DialogClose>
        <Button type="submit" disabled={pending}>
          Salvar template
        </Button>
      </div>
    </form>
  );
}

function RemoveDialog({
  template,
  scope,
  onClose,
  onConfirm,
}: {
  template: IssueTemplate | null;
  scope: ScopeProject | null;
  onClose: () => void;
  onConfirm: (template: IssueTemplate) => void;
}) {
  const type = template ? ISSUE_TYPE_LABELS[template.issueType] : "";
  return (
    <Dialog open={template !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={`Remover o template de ${type}?`}
        description={
          scope
            ? `O projeto ${scope.name} volta a usar o template de ${type} do padrão da empresa.`
            : `As tarefas do tipo ${type} ficam sem template nos projetos que usam o padrão da empresa. Os templates próprios dos projetos continuam como estão.`
        }
      >
        <div className="flex justify-end gap-2 px-5 py-5">
          <DialogClose asChild>
            <Button variant="outline">Cancelar</Button>
          </DialogClose>
          <Button variant="destructive" onClick={() => template && onConfirm(template)}>
            {scope ? "Usar o padrão" : "Remover"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
