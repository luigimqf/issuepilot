"use client";

import {
  nextOnboardingStep,
  ONBOARDING_STEP_LABELS,
  ONBOARDING_WIZARD_STEPS,
  currentOnboardingStep,
  type OnboardingWizardStep,
} from "@issue-pilot/domain";
import { Check } from "lucide-react";
import Link from "next/link";
import { useId, useState, useTransition } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Alert } from "@/components/ui/form";
import { ToastProvider, useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import { completeOnboardingStepAction } from "./actions";
import { ONBOARDING_STEP_CONTENT, ONBOARDING_TEXTS, stepCount } from "./onboarding-options";

/**
 * Assistente de onboarding na tela Início (RF-013; mockup design/telas/onboarding.html). Não bloqueia as
 * outras telas: cada etapa leva à tela que já existe e é concluída ao continuar ou pular.
 */
export function OnboardingWizard({ initialStep }: { initialStep: OnboardingWizardStep }) {
  // O aviso de conclusão aparece depois que o assistente some: o provider fica por fora.
  return (
    <ToastProvider>
      <Wizard initialStep={initialStep} />
    </ToastProvider>
  );
}

function Wizard({ initialStep }: { initialStep: OnboardingWizardStep }) {
  const [step, setStep] = useState<OnboardingWizardStep | null>(initialStep);
  const [failed, setFailed] = useState(false);
  const [pending, startTransition] = useTransition();
  const toast = useToast();
  const titleId = useId();

  if (step === null) return null;

  const total = ONBOARDING_WIZARD_STEPS.length;
  const position = ONBOARDING_WIZARD_STEPS.indexOf(step) + 1;
  const content = ONBOARDING_STEP_CONTENT[step];
  const last = position === total;

  // Continuar e pular gravam a mesma coisa: a etapa como concluída (decisão P6 da spec).
  const complete = () =>
    startTransition(async () => {
      setFailed(false);
      // A action pode nem responder (rede fora do ar): vale como falha ao salvar.
      const ok = await completeOnboardingStepAction(step).then(
        (result) => result.ok,
        () => false,
      );
      if (!ok) {
        setFailed(true);
        return;
      }
      const next = currentOnboardingStep(nextOnboardingStep(step));
      setStep(next);
      if (next === null) toast(ONBOARDING_TEXTS.done);
    });

  return (
    <section aria-labelledby={titleId} className="mb-8 rounded-lg border border-border">
      <div className="border-b border-border px-4 py-3.5">
        <h1 id={titleId} className="text-xl font-semibold">
          {ONBOARDING_TEXTS.title}
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">{ONBOARDING_TEXTS.intro}</p>
      </div>

      <ol
        aria-label={ONBOARDING_TEXTS.steps}
        className="flex flex-wrap gap-x-5 gap-y-2 border-b border-border px-4 py-3 text-sm"
      >
        {ONBOARDING_WIZARD_STEPS.map((item, index) => {
          const done = index < position - 1;
          const current = item === step;
          return (
            <li
              key={item}
              aria-current={current ? "step" : undefined}
              className={cn("flex items-center gap-2", current && "font-semibold")}
            >
              {done ? (
                <span className="flex size-5 items-center justify-center rounded-full border border-success">
                  <Check className="size-3 text-success" aria-hidden />
                </span>
              ) : (
                <span
                  aria-hidden
                  className={cn(
                    "flex size-5 items-center justify-center rounded-full border text-xs",
                    current ? "border-primary bg-primary text-primary-foreground" : "border-border",
                  )}
                >
                  {index + 1}
                </span>
              )}
              <span>
                {done && <span className="sr-only">{ONBOARDING_TEXTS.completed}</span>}
                {ONBOARDING_STEP_LABELS[item]}
              </span>
            </li>
          );
        })}
      </ol>

      <div className="px-4 py-4">
        {failed && <Alert>{ONBOARDING_TEXTS.saveError}</Alert>}
        <p className="text-xs text-muted-foreground">{stepCount(position, total)}</p>
        <h2 className="mt-1 text-[15px] font-semibold">{ONBOARDING_STEP_LABELS[step]}</h2>
        <p className="mt-1 text-sm">{content.description}</p>
        <div className="mt-3 flex flex-wrap gap-2">
          {content.links.map((link) => (
            <Link
              key={link.href}
              href={link.href}
              className={buttonVariants({ variant: "outline" })}
            >
              {link.label}
            </Link>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap justify-end gap-2 border-t border-border px-4 py-3">
        <Button variant="outline" disabled={pending} onClick={complete}>
          {ONBOARDING_TEXTS.skip}
        </Button>
        <Button disabled={pending} onClick={complete}>
          {last ? ONBOARDING_TEXTS.finish : ONBOARDING_TEXTS.next}
        </Button>
      </div>
    </section>
  );
}
