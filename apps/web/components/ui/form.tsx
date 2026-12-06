import { AlertCircle, Info } from "lucide-react";
import type { ReactNode } from "react";

// Peças de formulário compartilhadas pelas telas da feature 004 (mesmo visual da tela de Projetos).

export const inputClass =
  "h-9 w-full rounded-md border border-border bg-background px-2.5 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring aria-[invalid=true]:border-danger disabled:opacity-60";

export const textareaClass =
  "w-full resize-y rounded-md border border-border bg-background px-2.5 py-2 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring aria-[invalid=true]:border-danger";

/** Erro da ação (role="alert"). */
export function Alert({ children }: { children: ReactNode }) {
  return (
    <div
      role="alert"
      className="mb-4 flex items-start gap-2 rounded-md border border-l-4 border-border border-l-danger px-4 py-3 text-sm"
    >
      <AlertCircle className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden />
      <div>{children}</div>
    </div>
  );
}

/** Aviso informativo (não é erro). */
export function Notice({ children }: { children: ReactNode }) {
  return (
    <div className="mb-4 flex items-start gap-2 rounded-md border border-l-4 border-border border-l-primary px-4 py-3 text-sm">
      <Info className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
      <div>{children}</div>
    </div>
  );
}

export function FieldError({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <span id={id} className="flex items-center gap-1 text-xs text-danger">
      <AlertCircle className="size-3 shrink-0" aria-hidden />
      {children}
    </span>
  );
}
