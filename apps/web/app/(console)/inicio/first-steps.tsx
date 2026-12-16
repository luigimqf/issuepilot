"use client";

import {
  FIRST_STEP_LABELS,
  FIRST_STEPS_MESSAGES,
  LINKED_ACCOUNT_MESSAGES,
  type FirstStep,
  type FirstSteps as Steps,
} from "@issue-pilot/contracts";
import { Check } from "lucide-react";
import Link from "next/link";
import { useState, useTransition } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Alert } from "@/components/ui/form";
import { acknowledgeStepAction, dismissFirstStepsAction } from "./first-steps-actions";
import { FIRST_STEP_LINKS } from "./first-steps-options";

const F = FIRST_STEPS_MESSAGES;

/**
 * Primeiros passos (RF-030; mockup design/telas/inicio.html), acima da saudação ou da Saúde da configuração.
 * A página só o monta quando há passo a mostrar; ao marcar o último, fica "Tudo pronto" até a próxima visita.
 */
export function FirstSteps({
  initial,
  trackerAvailable,
}: {
  initial: Steps;
  /** O Jira está conectado ao tenant: sem ele, o passo da conta explica o que falta. */
  trackerAvailable: boolean;
}) {
  const [steps, setSteps] = useState(initial.steps);
  const [dismissed, setDismissed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  if (dismissed) return null;

  const allDone = steps.every((step) => step.done);
  const acknowledge = (step: FirstStep) =>
    startTransition(async () => {
      const updated = await acknowledgeStepAction(step.id);
      if (updated) setSteps(updated.steps);
      setError(updated ? null : F.acknowledgeFailed);
    });
  const dismiss = () =>
    startTransition(async () => {
      if (await dismissFirstStepsAction()) setDismissed(true);
      else setError(F.dismissFailed);
    });

  return (
    <section
      aria-labelledby="primeiros-passos"
      className="mb-6 rounded-lg border border-border text-sm"
    >
      <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
        <h2 id="primeiros-passos" className="text-[15px] font-semibold">
          {F.title}
        </h2>
        {!allDone && (
          <Button variant="outline" size="sm" disabled={pending} onClick={dismiss}>
            {F.dismiss}
          </Button>
        )}
      </div>
      {error && (
        <div className="px-4 pt-4">
          <Alert>{error}</Alert>
        </div>
      )}
      {allDone ? (
        <p role="status" className="flex items-center gap-2 p-4">
          <Check className="size-4 text-success" aria-hidden />
          {F.allDone}
        </p>
      ) : (
        <ul>
          {steps.map((step) => (
            <Step
              key={step.id}
              step={step}
              description={
                step.id === "link_jira_account" && !step.done && !trackerAvailable
                  ? LINKED_ACCOUNT_MESSAGES.trackerNotConnected
                  : F.descriptions[step.id]
              }
              pending={pending}
              onAcknowledge={() => acknowledge(step)}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function Step({
  step,
  description,
  pending,
  onAcknowledge,
}: {
  step: FirstStep;
  description: string;
  pending: boolean;
  onAcknowledge: () => void;
}) {
  const link = FIRST_STEP_LINKS[step.id];
  const label = FIRST_STEP_LABELS[step.id];
  return (
    <li
      data-step-label={label}
      className="flex flex-wrap items-start gap-3 border-b border-border px-4 py-3.5 last:border-b-0"
    >
      <span
        aria-hidden
        className={`flex size-5 shrink-0 items-center justify-center rounded-full border ${step.done ? "border-success" : "border-muted-foreground"}`}
      >
        {step.done && <Check className="size-3 text-success" />}
      </span>
      <div className="min-w-0 flex-1 basis-60">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium">{label}</span>
          <span className="rounded-full border border-border px-2 text-xs">
            {step.done ? F.done : F.pending}
          </span>
        </div>
        <p className="mt-0.5 text-muted-foreground">{description}</p>
      </div>
      {!step.done && (
        <div className="ml-auto flex flex-wrap gap-2 max-sm:ml-0 max-sm:pl-8">
          {link && (
            <Link href={link.href} className={buttonVariants({ variant: "outline", size: "sm" })}>
              {link.label}
            </Link>
          )}
          {step.informative && (
            <Button
              variant="outline"
              size="sm"
              disabled={pending}
              aria-label={`${F.acknowledge}: ${label}`}
              onClick={onAcknowledge}
            >
              {F.acknowledge}
            </Button>
          )}
        </div>
      )}
    </li>
  );
}
