"use client";

import type { Invitation, Role, RoleKey, Tenant, User } from "@issue-pilot/contracts";
import { AlertCircle, Mail, MoreHorizontal, UserPlus, Users, X } from "lucide-react";
import {
  createContext,
  useContext,
  useState,
  useTransition,
  type FormEvent,
  type ReactNode,
} from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ToastProvider, useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import {
  assignRoleAction,
  inviteAction,
  removeRoleAction,
  revokeInvitationAction,
  saveSettingsAction,
  setJiraAccountAction,
  setUserStatusAction,
  type ActionResult,
} from "./actions";
import { UserDevicesDialog } from "./user-devices-dialog";

// Textos da spec (specs/features/001-tenancy-rbac/spec.md › Textos da interface) e do mockup aprovado.
const ROLE_HELP =
  "O papel define o que a pessoa pode ver e fazer. Restrinja a um projeto se ela não precisar do tenant inteiro.";
const DATE_FORMAT = new Intl.DateTimeFormat("pt-BR", {
  timeZone: "America/Sao_Paulo",
  dateStyle: "short",
  timeStyle: "short",
});

const inputClass =
  "h-9 w-full rounded-md border border-border bg-background px-2.5 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring aria-[invalid=true]:border-danger";

interface Props {
  currentUserId: string;
  tenant: Tenant;
  users: User[];
  invitations: Invitation[];
  roles: Role[];
  projects: ProjectOption[];
}

/** Projeto para o campo Projeto (só ativos) e para nomear papéis restritos (todos). */
export interface ProjectOption {
  id: string;
  name: string;
  archived: boolean;
}

const ProjectsContext = createContext<ProjectOption[]>([]);

export function UsersAndRoles(props: Props) {
  return (
    <ProjectsContext.Provider value={props.projects}>
      <ToastProvider>
        <Screen {...props} />
      </ToastProvider>
    </ProjectsContext.Provider>
  );
}

/** Nome do projeto de um papel restrito (projeto que o usuário não enxerga: "projeto"). */
function useProjectName() {
  const projects = useContext(ProjectsContext);
  return (id: string) => projects.find((p) => p.id === id)?.name ?? "projeto";
}

function Screen({ tenant, users, invitations, roles }: Props) {
  const [error, setError] = useState<string | null>(null);
  const [invite, setInvite] = useState<{ open: boolean; email?: string; roleKey?: RoleKey }>({
    open: false,
  });
  const roleName = (key: RoleKey) => roles.find((r) => r.key === key)?.name ?? key;

  /** Erros de regra (ex. último Tenant Admin) aparecem no alerta do topo; sucesso limpa o alerta. */
  const report = (result: ActionResult) => setError(result.ok ? null : result.message);

  return (
    <div>
      <div className="mb-5 flex flex-col items-stretch gap-4 sm:flex-row sm:items-center sm:justify-between">
        <h1 className="text-xl font-semibold">Usuários e papéis</h1>
        <Button onClick={() => setInvite({ open: true })}>
          <UserPlus aria-hidden />
          Convidar pessoa
        </Button>
      </div>

      {error && (
        <div
          role="alert"
          className="mb-4 flex items-start gap-2 rounded-md border border-l-4 border-border border-l-danger px-4 py-3"
        >
          <AlertCircle className="mt-0.5 size-4 text-danger" aria-hidden />
          <div>{error}</div>
        </div>
      )}

      <People users={users} roles={roles} roleName={roleName} report={report} />
      <Invitations
        invitations={invitations}
        roleName={roleName}
        report={report}
        onInviteAgain={(i) =>
          setInvite({ open: true, email: i.email, roleKey: i.roles[0]?.roleKey })
        }
      />
      <PipelineSettings tenant={tenant} />

      <InviteDialog
        key={`${invite.open}-${invite.email ?? ""}`}
        open={invite.open}
        initialEmail={invite.email}
        initialRole={invite.roleKey}
        roles={roles}
        onOpenChange={(open) => setInvite((current) => ({ ...current, open }))}
      />
    </div>
  );
}

function Card({
  id,
  title,
  aside,
  children,
}: {
  id: string;
  title: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="mb-6 rounded-lg border border-border">
      <div className="flex items-center justify-between border-b border-border px-4 py-3.5">
        <h2 id={id} className="text-[15px] font-semibold">
          {title}
        </h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

function EmptyState({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 px-4 py-8 text-center text-muted-foreground">
      {icon}
      <div>{children}</div>
    </div>
  );
}

const th = "px-4 py-2.5 text-left text-xs font-medium whitespace-nowrap text-muted-foreground";
const td = "border-t border-border px-4 py-2.5 align-middle";

// ───────────── Pessoas ─────────────

function People({
  users,
  roles,
  roleName,
  report,
}: {
  users: User[];
  roles: Role[];
  roleName: (key: RoleKey) => string;
  report: (result: ActionResult) => void;
}) {
  const projectName = useProjectName();
  const [pending, startTransition] = useTransition();
  const [assignFor, setAssignFor] = useState<User | null>(null);
  const [jiraFor, setJiraFor] = useState<User | null>(null);
  const [devicesFor, setDevicesFor] = useState<User | null>(null);
  const run = (action: () => Promise<ActionResult>) =>
    startTransition(async () => report(await action()));

  return (
    <Card
      id="pessoas-titulo"
      title="Pessoas"
      aside={
        <span className="text-sm text-muted-foreground">
          {users.length === 1 ? "1 pessoa" : `${users.length} pessoas`}
        </span>
      }
    >
      {users.length <= 1 ? (
        <EmptyState icon={<Users className="size-7" aria-hidden />}>
          Só você por aqui. Convide as pessoas da empresa.
        </EmptyState>
      ) : null}
      <div className="overflow-x-auto" aria-busy={pending}>
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr>
              <th className={th}>Nome</th>
              <th className={th}>Papéis</th>
              <th className={`${th} hidden md:table-cell`}>Conta do Jira</th>
              <th className={th}>Status</th>
              <th className={th}>
                <span className="sr-only md:not-sr-only">Ações</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {users.map((user) => (
              <tr key={user.id}>
                <td className={td}>
                  <div className="flex flex-col">
                    <span>{user.name}</span>
                    <small className="text-muted-foreground">{user.email}</small>
                  </div>
                </td>
                <td className={td}>
                  <div className="flex flex-wrap gap-1">
                    {(user.roleAssignments ?? []).map((assignment) => {
                      const label = `${roleName(assignment.roleKey)}${assignment.projectId ? ` em ${projectName(assignment.projectId)}` : ""}`;
                      return (
                        <span
                          key={assignment.id}
                          className="inline-flex items-center gap-1 rounded-full border border-border px-2 py-px text-xs whitespace-nowrap"
                        >
                          {roleName(assignment.roleKey)}
                          {assignment.projectId && (
                            <span className="text-muted-foreground">
                              · {projectName(assignment.projectId)}
                            </span>
                          )}
                          <button
                            type="button"
                            aria-label={`Remover papel ${label}`}
                            className="rounded-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                            onClick={() => run(() => removeRoleAction(assignment.id))}
                          >
                            <X className="size-3" aria-hidden />
                          </button>
                        </span>
                      );
                    })}
                  </div>
                </td>
                <td className={`${td} hidden md:table-cell`}>
                  {user.issueTrackerAccountId ? (
                    <span className="font-mono text-xs" title={user.issueTrackerAccountId}>
                      {user.issueTrackerAccountId.length > 12
                        ? `${user.issueTrackerAccountId.slice(0, 12)}…`
                        : user.issueTrackerAccountId}
                    </span>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </td>
                <td className={td}>
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      aria-hidden
                      className={`size-2 rounded-full ${user.status === "active" ? "bg-success" : "bg-muted-foreground"}`}
                    />
                    {user.status === "active" ? "Ativo" : "Desativado"}
                  </span>
                </td>
                <td className={td}>
                  <div className="flex justify-end gap-1">
                    {user.status === "deactivated" ? (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => run(() => setUserStatusAction(user.id, "active"))}
                      >
                        Reativar
                      </Button>
                    ) : (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label={`Mais ações para ${user.name}`}
                          >
                            <MoreHorizontal aria-hidden />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent>
                          <DropdownMenuItem onSelect={() => setAssignFor(user)}>
                            Atribuir papel
                          </DropdownMenuItem>
                          <DropdownMenuItem onSelect={() => setJiraFor(user)}>
                            Informar conta do Jira
                          </DropdownMenuItem>
                          <DropdownMenuItem onSelect={() => setDevicesFor(user)}>
                            Dispositivos
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            onSelect={() => run(() => setUserStatusAction(user.id, "deactivated"))}
                          >
                            Desativar
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <AssignRoleDialog
        user={assignFor}
        roles={roles}
        onClose={() => setAssignFor(null)}
        report={report}
      />
      <JiraDialog user={jiraFor} onClose={() => setJiraFor(null)} report={report} />
      <UserDevicesDialog user={devicesFor} onClose={() => setDevicesFor(null)} />
    </Card>
  );
}

function RoleAndProjectFields({ roles, defaultRole }: { roles: Role[]; defaultRole?: RoleKey }) {
  const projects = useContext(ProjectsContext);
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="papel" className="text-sm font-medium">
            Papel
          </label>
          <select
            id="papel"
            name="roleKey"
            defaultValue={defaultRole ?? "developer"}
            className={inputClass}
          >
            {roles.map((role) => (
              <option key={role.key} value={role.key}>
                {role.name}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="projeto" className="text-sm font-medium">
            Projeto
          </label>
          <select id="projeto" name="projectId" defaultValue="" className={inputClass}>
            <option value="">Tenant inteiro</option>
            {projects
              .filter((p) => !p.archived)
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
          </select>
        </div>
      </div>
      <p className="mt-2 text-xs text-muted-foreground">{ROLE_HELP}</p>
    </>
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

function DialogFooter({ pending, submitLabel }: { pending: boolean; submitLabel: string }) {
  return (
    <div className="flex justify-end gap-2 px-5 pb-5">
      <DialogClose asChild>
        <Button variant="outline">Cancelar</Button>
      </DialogClose>
      <Button type="submit" disabled={pending}>
        {submitLabel}
      </Button>
    </div>
  );
}

function InviteDialog({
  open,
  onOpenChange,
  roles,
  initialEmail,
  initialRole,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  roles: Role[];
  initialEmail?: string;
  initialRole?: RoleKey;
}) {
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  const [failure, setFailure] = useState<{ message: string; field?: string } | null>(null);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const email = String(form.get("email") ?? "").trim();
    startTransition(async () => {
      const result = await inviteAction({
        email,
        roleKey: form.get("roleKey") as RoleKey,
        projectId: (form.get("projectId") as string) || null,
      });
      if (result.ok) {
        toast(`Convite enviado para ${email}.`);
        onOpenChange(false);
      } else {
        setFailure({ message: result.message, field: result.field });
      }
    });
  }

  const emailError = failure?.field === "email" ? failure.message : null;
  const formError = failure && failure.field !== "email" ? failure.message : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Convidar pessoa">
        <form noValidate onSubmit={submit}>
          <div className="px-5 py-4">
            {formError && (
              <div
                role="alert"
                className="mb-4 flex items-start gap-2 rounded-md border border-l-4 border-border border-l-danger px-4 py-3 text-sm"
              >
                <AlertCircle className="mt-0.5 size-4 text-danger" aria-hidden />
                <div>{formError}</div>
              </div>
            )}
            <div className="mb-4 flex flex-col gap-1.5">
              <label htmlFor="email" className="text-sm font-medium">
                E-mail corporativo
              </label>
              <input
                id="email"
                name="email"
                type="email"
                autoComplete="off"
                defaultValue={initialEmail}
                placeholder="nome@empresa.com.br"
                aria-invalid={Boolean(emailError)}
                aria-describedby={emailError ? "email-erro" : undefined}
                className={inputClass}
              />
              {emailError && <FieldError id="email-erro">{emailError}</FieldError>}
            </div>
            <RoleAndProjectFields roles={roles} defaultRole={initialRole} />
          </div>
          <DialogFooter pending={pending} submitLabel="Enviar convite" />
        </form>
      </DialogContent>
    </Dialog>
  );
}

function AssignRoleDialog({
  user,
  roles,
  onClose,
  report,
}: {
  user: User | null;
  roles: Role[];
  onClose: () => void;
  report: (result: ActionResult) => void;
}) {
  const [pending, startTransition] = useTransition();
  const [failure, setFailure] = useState<string | null>(null);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!user) return;
    const form = new FormData(event.currentTarget);
    startTransition(async () => {
      const result = await assignRoleAction(
        user.id,
        form.get("roleKey") as RoleKey,
        (form.get("projectId") as string) || null,
      );
      if (result.ok) {
        report(result);
        onClose();
      } else {
        setFailure(result.message);
      }
    });
  }

  return (
    <Dialog
      open={user !== null}
      onOpenChange={(open) => {
        if (!open) {
          setFailure(null);
          onClose();
        }
      }}
    >
      <DialogContent
        title="Atribuir papel"
        description={user ? `${user.name} · ${user.email}` : undefined}
      >
        <form noValidate onSubmit={submit}>
          <div className="px-5 py-4">
            {failure && (
              <div role="alert" className="mb-4 text-sm text-danger">
                {failure}
              </div>
            )}
            <RoleAndProjectFields roles={roles} />
          </div>
          <DialogFooter pending={pending} submitLabel="Salvar" />
        </form>
      </DialogContent>
    </Dialog>
  );
}

function JiraDialog({
  user,
  onClose,
  report,
}: {
  user: User | null;
  onClose: () => void;
  report: (result: ActionResult) => void;
}) {
  const [pending, startTransition] = useTransition();
  const [failure, setFailure] = useState<string | null>(null);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!user) return;
    const value = String(new FormData(event.currentTarget).get("jira") ?? "");
    startTransition(async () => {
      const result = await setJiraAccountAction(user.id, value);
      if (result.ok) {
        report(result);
        onClose();
      } else {
        setFailure(result.message);
      }
    });
  }

  return (
    <Dialog
      open={user !== null}
      onOpenChange={(open) => {
        if (!open) {
          setFailure(null);
          onClose();
        }
      }}
    >
      <DialogContent
        title="Informar conta do Jira"
        description={user ? `${user.name} · ${user.email}` : undefined}
      >
        <form noValidate onSubmit={submit}>
          <div className="flex flex-col gap-1.5 px-5 py-4">
            <label htmlFor="jira" className="text-sm font-medium">
              Conta do Jira
            </label>
            <input
              id="jira"
              name="jira"
              type="text"
              maxLength={128}
              defaultValue={user?.issueTrackerAccountId ?? ""}
              placeholder="5b10ac8d82e05b22cc7d4ef5"
              aria-describedby="jira-ajuda"
              className={cn(inputClass, "font-mono")}
            />
            <span id="jira-ajuda" className="text-xs text-muted-foreground">
              Preencha só se o vínculo automático por e-mail não funcionar.
            </span>
            {failure && <FieldError id="jira-erro">{failure}</FieldError>}
          </div>
          <DialogFooter pending={pending} submitLabel="Salvar" />
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ───────────── Convites ─────────────

function Invitations({
  invitations,
  roleName,
  report,
  onInviteAgain,
}: {
  invitations: Invitation[];
  roleName: (key: RoleKey) => string;
  report: (result: ActionResult) => void;
  onInviteAgain: (invitation: Invitation) => void;
}) {
  const projectName = useProjectName();
  const [pending, startTransition] = useTransition();
  const pendingEmails = new Set(
    invitations.filter((i) => i.status === "pending").map((i) => i.email),
  );
  // Um expirado só aparece se ainda não houver convite novo para o mesmo e-mail.
  const visible = invitations.filter((i) => i.status === "pending" || !pendingEmails.has(i.email));

  return (
    <Card id="convites-titulo" title="Convites pendentes">
      {visible.length === 0 ? (
        <EmptyState icon={<Mail className="size-7" aria-hidden />}>
          Nenhum convite pendente.
        </EmptyState>
      ) : (
        <div className="overflow-x-auto" aria-busy={pending}>
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr>
                <th className={th}>E-mail corporativo</th>
                <th className={th}>Papéis</th>
                <th className={`${th} hidden md:table-cell`}>Expira em</th>
                <th className={th}>
                  <span className="sr-only">Ações</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {visible.map((invitation) => (
                <tr key={invitation.id}>
                  <td className={td}>{invitation.email}</td>
                  <td className={td}>
                    <div className="flex flex-wrap gap-1">
                      {invitation.roles.map((role, index) => (
                        <span
                          key={index}
                          className="inline-flex items-center gap-1 rounded-full border border-border px-2 py-px text-xs whitespace-nowrap"
                        >
                          {roleName(role.roleKey)}
                          {role.projectId && (
                            <span className="text-muted-foreground">
                              · {projectName(role.projectId)}
                            </span>
                          )}
                        </span>
                      ))}
                    </div>
                  </td>
                  <td className={`${td} hidden md:table-cell`}>
                    {invitation.status === "expired" ? (
                      <span className="inline-flex items-center gap-1.5">
                        <span aria-hidden className="size-2 rounded-full bg-warning" />
                        Expirado
                      </span>
                    ) : (
                      DATE_FORMAT.format(new Date(invitation.expiresAt))
                    )}
                  </td>
                  <td className={td}>
                    <div className="flex justify-end">
                      {invitation.status === "expired" ? (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => onInviteAgain(invitation)}
                        >
                          Convidar de novo
                        </Button>
                      ) : (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() =>
                            startTransition(async () =>
                              report(await revokeInvitationAction(invitation.id)),
                            )
                          }
                        >
                          Revogar convite
                        </Button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

// ───────────── Configurações da pipeline ─────────────

function PipelineSettings({ tenant }: { tenant: Tenant }) {
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  const [limitError, setLimitError] = useState<string | null>(null);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const raw = String(form.get("gateIterationLimit") ?? "");
    startTransition(async () => {
      const result = await saveSettingsAction({
        gateIterationLimit: raw === "" ? Number.NaN : Number(raw),
        scopeChangeApprover: form.get("scopeChangeApprover") as "po_only" | "po_or_tech_lead",
      });
      if (result.ok) {
        setLimitError(null);
        toast("Configurações salvas.");
      } else {
        setLimitError(result.message);
      }
    });
  }

  return (
    <Card id="config-titulo" title="Configurações da pipeline">
      <form noValidate onSubmit={submit} className="p-4">
        <div className="mb-4 flex flex-col gap-1.5">
          <label htmlFor="limite" className="text-sm font-medium">
            Tentativas automáticas de correção antes de escalar para o dev
          </label>
          <input
            id="limite"
            name="gateIterationLimit"
            type="number"
            min={1}
            max={10}
            defaultValue={tenant.gateIterationLimit}
            aria-invalid={Boolean(limitError)}
            aria-describedby={limitError ? "limite-erro" : undefined}
            className={cn(inputClass, "w-24")}
          />
          {limitError && <FieldError id="limite-erro">{limitError}</FieldError>}
        </div>
        <fieldset className="mb-4">
          <legend className="mb-1.5 text-sm font-medium">Quem decide mudanças de escopo</legend>
          <div className="flex flex-wrap gap-4 text-sm">
            <label className="flex items-center gap-1.5">
              <input
                type="radio"
                name="scopeChangeApprover"
                value="po_only"
                defaultChecked={(tenant.scopeChangeApprover ?? "po_only") === "po_only"}
              />
              Só o PO
            </label>
            <label className="flex items-center gap-1.5">
              <input
                type="radio"
                name="scopeChangeApprover"
                value="po_or_tech_lead"
                defaultChecked={tenant.scopeChangeApprover === "po_or_tech_lead"}
              />
              PO ou Tech Lead
            </label>
          </div>
        </fieldset>
        <Button type="submit" disabled={pending}>
          Salvar
        </Button>
      </form>
    </Card>
  );
}
