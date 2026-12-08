"use client";

import * as DialogPrimitive from "@radix-ui/react-dialog";
import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

// Diálogo do shadcn/ui (Radix), ajustado ao tema.
export const Dialog = DialogPrimitive.Root;
export const DialogTrigger = DialogPrimitive.Trigger;
export const DialogClose = DialogPrimitive.Close;

export function DialogContent({
  title,
  description,
  children,
  className,
  role,
}: {
  title: string;
  description?: ReactNode;
  children: ReactNode;
  className?: string;
  /** `alertdialog` em confirmação de ação que não se desfaz. */
  role?: "dialog" | "alertdialog";
}) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-slate-950/45" />
      <DialogPrimitive.Content
        {...(description ? {} : { "aria-describedby": undefined })}
        {...(role ? { role } : {})}
        className={cn(
          "fixed top-1/2 left-1/2 z-50 w-[min(480px,calc(100%-2rem))] -translate-x-1/2 -translate-y-1/2 rounded-lg border border-border bg-background shadow-2xl focus:outline-none",
          className,
        )}
      >
        <div className="px-5 pt-4">
          <DialogPrimitive.Title className="text-[15px] font-semibold">
            {title}
          </DialogPrimitive.Title>
          {description && (
            <DialogPrimitive.Description className="mt-1 text-sm text-muted-foreground">
              {description}
            </DialogPrimitive.Description>
          )}
        </div>
        {children}
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}
