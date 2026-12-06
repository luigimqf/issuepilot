"use client";

import {
  COMPANY_PROFILE_LIMITS,
  PROFILE_MESSAGES,
  type CompanyProfile,
} from "@issue-pilot/contracts";
import { Plus, X } from "lucide-react";
import { useId, useRef, useState, useTransition, type FormEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Alert, FieldError, inputClass, Notice, textareaClass } from "@/components/ui/form";
import { ToastProvider, useToast } from "@/components/ui/toast";
import { saveCompanyProfileAction } from "./actions";

// Textos da spec (specs/features/004-perfil-empresa-templates/spec.md › Textos da interface) e do mockup
// aprovado (design/telas/perfil-da-empresa.html).
const DOR_HELP =
  "O que toda tarefa precisa ter para entrar na pipeline, além dos campos obrigatórios do template.";
const DOD_HELP = "O que precisa ser verdade para uma entrega ser considerada concluída.";
const INCOMPLETE_TERM = "Preencha o termo e a definição.";
const NOT_INFORMED = "Não informado";

interface Props {
  profile: CompanyProfile;
  /** `company_profile.manage` no tenant inteiro. */
  canEdit: boolean;
}

export function CompanyProfileScreen(props: Props) {
  return (
    <ToastProvider>
      <div>
        <div className="mb-5">
          <h1 className="text-xl font-semibold">Perfil da empresa</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Estas informações entram em toda spec gerada para a sua empresa.
          </p>
        </div>
        {props.canEdit ? <Editor profile={props.profile} /> : <ReadOnly profile={props.profile} />}
      </div>
    </ToastProvider>
  );
}

type Term = { id: number; term: string; definition: string };
type Criterion = { id: number; criterion: string };

function Editor({ profile }: { profile: CompanyProfile }) {
  const toast = useToast();
  const nextId = useRef(0);
  const newId = () => nextId.current++;
  const [pending, startTransition] = useTransition();
  const [description, setDescription] = useState(profile.companyDescription ?? "");
  const [prStandard, setPrStandard] = useState(profile.prStandard ?? "");
  const [glossary, setGlossary] = useState<Term[]>(() =>
    (profile.domainGlossary ?? []).map((entry) => ({ id: newId(), ...entry })),
  );
  const [ready, setReady] = useState<Criterion[]>(() =>
    (profile.definitionOfReady ?? []).map((entry) => ({ id: newId(), ...entry })),
  );
  const [done, setDone] = useState<Criterion[]>(() =>
    (profile.definitionOfDone ?? []).map((entry) => ({ id: newId(), ...entry })),
  );
  const [error, setError] = useState<string | null>(null);
  const [incompleteTerms, setIncompleteTerms] = useState<number[]>([]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // Linhas em branco são ignoradas; termo sem definição (ou o contrário) precisa ser completado.
    const terms = glossary.filter((entry) => entry.term.trim() || entry.definition.trim());
    const incomplete = terms
      .filter((entry) => !entry.term.trim() || !entry.definition.trim())
      .map((entry) => entry.id);
    setIncompleteTerms(incomplete);
    if (incomplete.length > 0) {
      setError("Revise os campos destacados.");
      return;
    }
    const criteria = (list: Criterion[]) =>
      list
        .filter((entry) => entry.criterion.trim())
        .map((entry) => ({ criterion: entry.criterion }));
    startTransition(async () => {
      const result = await saveCompanyProfileAction({
        companyDescription: description,
        domainGlossary: terms.map(({ term, definition }) => ({ term, definition })),
        definitionOfReady: criteria(ready),
        definitionOfDone: criteria(done),
        prStandard,
      });
      setError(result.ok ? null : result.message);
      if (result.ok) toast(PROFILE_MESSAGES.companySaved);
    });
  }

  return (
    <form noValidate onSubmit={submit}>
      {error && <Alert>{error}</Alert>}

      <section className="mb-6 rounded-lg border border-border p-4">
        <TextArea
          label="Descrição da empresa"
          help="O que a empresa faz e para quem. Até 5.000 caracteres."
          value={description}
          onChange={setDescription}
        />
      </section>

      <Group
        legend="Glossário de domínio"
        help="Termos do negócio que a IA precisa entender do mesmo jeito que o time."
      >
        {glossary.length === 0 && <Empty>Nenhum termo ainda.</Empty>}
        {glossary.map((entry) => (
          <TermRow
            key={entry.id}
            entry={entry}
            invalid={incompleteTerms.includes(entry.id)}
            onChange={(next) =>
              setGlossary((list) => list.map((e) => (e.id === entry.id ? next : e)))
            }
            onRemove={() => setGlossary((list) => list.filter((e) => e.id !== entry.id))}
          />
        ))}
        <Button
          size="sm"
          variant="outline"
          disabled={glossary.length >= COMPANY_PROFILE_LIMITS.glossaryItems}
          onClick={() =>
            setGlossary((list) => [...list, { id: newId(), term: "", definition: "" }])
          }
        >
          <Plus aria-hidden />
          Adicionar termo
        </Button>
      </Group>

      <CriteriaGroup
        legend="Definition of Ready"
        help={DOR_HELP}
        list={ready}
        onChange={setReady}
        newId={newId}
      />
      <CriteriaGroup
        legend="Definition of Done"
        help={DOD_HELP}
        list={done}
        onChange={setDone}
        newId={newId}
      />

      <section className="mb-6 rounded-lg border border-border p-4">
        <TextArea
          label="Padrão de PR"
          help="Como devem ser o título e a descrição dos pull requests. Até 5.000 caracteres."
          value={prStandard}
          onChange={setPrStandard}
        />
      </section>

      <div className="flex flex-wrap items-center justify-between gap-4">
        <span className="text-xs text-muted-foreground">
          Limites: 200 termos e 50 critérios em cada lista. Linhas em branco são ignoradas ao
          salvar.
        </span>
        <Button type="submit" disabled={pending}>
          Salvar perfil
        </Button>
      </div>
    </form>
  );
}

function TextArea({
  label,
  help,
  value,
  onChange,
}: {
  label: string;
  help: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <textarea
        id={id}
        rows={3}
        maxLength={COMPANY_PROFILE_LIMITS.text}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-describedby={`${id}-ajuda`}
        className={textareaClass}
      />
      <span id={`${id}-ajuda`} className="text-xs text-muted-foreground">
        {help}
      </span>
    </div>
  );
}

function Group({ legend, help, children }: { legend: string; help: string; children: ReactNode }) {
  return (
    <fieldset className="mb-6 min-w-0 rounded-lg border border-border px-4 pt-2 pb-4">
      <legend className="px-1.5 text-[15px] font-semibold">{legend}</legend>
      <p className="mb-3 text-xs text-muted-foreground">{help}</p>
      {children}
    </fieldset>
  );
}

const Empty = ({ children }: { children: ReactNode }) => (
  <div className="py-3 text-sm text-muted-foreground">{children}</div>
);

function TermRow({
  entry,
  invalid,
  onChange,
  onRemove,
}: {
  entry: Term;
  invalid: boolean;
  onChange: (entry: Term) => void;
  onRemove: () => void;
}) {
  const id = useId();
  return (
    <div className="mb-3 grid grid-cols-[1fr_auto] items-start gap-3 sm:grid-cols-[1fr_2fr_auto]">
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${id}-termo`} className="text-sm font-medium">
          Termo
        </label>
        <input
          id={`${id}-termo`}
          type="text"
          autoComplete="off"
          maxLength={COMPANY_PROFILE_LIMITS.term}
          value={entry.term}
          onChange={(e) => onChange({ ...entry, term: e.target.value })}
          aria-invalid={invalid && !entry.term.trim()}
          className={inputClass}
        />
      </div>
      <div className="col-start-1 flex flex-col gap-1.5 sm:col-start-2">
        <label htmlFor={`${id}-definicao`} className="text-sm font-medium">
          Definição
        </label>
        <input
          id={`${id}-definicao`}
          type="text"
          autoComplete="off"
          maxLength={COMPANY_PROFILE_LIMITS.definition}
          value={entry.definition}
          onChange={(e) => onChange({ ...entry, definition: e.target.value })}
          aria-invalid={invalid && !entry.definition.trim()}
          aria-describedby={invalid ? `${id}-erro` : undefined}
          className={inputClass}
        />
        {invalid && <FieldError id={`${id}-erro`}>{INCOMPLETE_TERM}</FieldError>}
      </div>
      <Button
        size="icon"
        variant="ghost"
        className="row-start-1 mt-6.5 sm:col-start-3"
        aria-label={entry.term.trim() ? `Remover o termo ${entry.term.trim()}` : "Remover o termo"}
        onClick={onRemove}
      >
        <X className="size-4" aria-hidden />
      </Button>
    </div>
  );
}

function CriteriaGroup({
  legend,
  help,
  list,
  onChange,
  newId,
}: {
  legend: string;
  help: string;
  list: Criterion[];
  onChange: (update: (list: Criterion[]) => Criterion[]) => void;
  newId: () => number;
}) {
  const id = useId();
  return (
    <Group legend={legend} help={help}>
      {list.length === 0 && <Empty>Nenhum critério ainda.</Empty>}
      {list.map((entry, index) => (
        <div key={entry.id} className="mb-3 grid grid-cols-[1fr_auto] items-start gap-3">
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${id}-${entry.id}`} className="text-sm font-medium">
              Critério
            </label>
            <input
              id={`${id}-${entry.id}`}
              type="text"
              autoComplete="off"
              maxLength={COMPANY_PROFILE_LIMITS.criterion}
              value={entry.criterion}
              onChange={(e) =>
                onChange((current) =>
                  current.map((c) => (c.id === entry.id ? { ...c, criterion: e.target.value } : c)),
                )
              }
              className={inputClass}
            />
          </div>
          <Button
            size="icon"
            variant="ghost"
            className="mt-6.5"
            aria-label={`Remover o critério ${index + 1} da ${legend}`}
            onClick={() => onChange((current) => current.filter((c) => c.id !== entry.id))}
          >
            <X className="size-4" aria-hidden />
          </Button>
        </div>
      ))}
      <Button
        size="sm"
        variant="outline"
        disabled={list.length >= COMPANY_PROFILE_LIMITS.criteria}
        onClick={() => onChange((current) => [...current, { id: newId(), criterion: "" }])}
      >
        <Plus aria-hidden />
        Adicionar critério
      </Button>
    </Group>
  );
}

function ReadOnly({ profile }: { profile: CompanyProfile }) {
  const glossary = profile.domainGlossary ?? [];
  const section = "mt-4 text-[15px] font-semibold first:mt-0";
  const missing = <p className="mt-1 text-sm text-muted-foreground">{NOT_INFORMED}</p>;
  const criteria = (list: Array<{ criterion: string }> = []) =>
    list.length === 0 ? (
      missing
    ) : (
      <ul className="mt-1 list-disc pl-5 text-sm">
        {list.map((entry, index) => (
          <li key={index}>{entry.criterion}</li>
        ))}
      </ul>
    );
  return (
    <>
      <Notice>Só PO e Tenant Admin editam o perfil da empresa.</Notice>
      <section className="rounded-lg border border-border p-4">
        <h2 className={section}>Descrição da empresa</h2>
        {profile.companyDescription ? (
          <p className="mt-1 text-sm whitespace-pre-wrap">{profile.companyDescription}</p>
        ) : (
          missing
        )}
        <h2 className={section}>Glossário de domínio</h2>
        {glossary.length === 0 ? (
          missing
        ) : (
          <dl className="mt-1 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-sm">
            {glossary.map((entry, index) => (
              <div key={index} className="contents">
                <dt className="font-medium">{entry.term}</dt>
                <dd className="text-muted-foreground">{entry.definition}</dd>
              </div>
            ))}
          </dl>
        )}
        <h2 className={section}>Definition of Ready</h2>
        {criteria(profile.definitionOfReady)}
        <h2 className={section}>Definition of Done</h2>
        {criteria(profile.definitionOfDone)}
        <h2 className={section}>Padrão de PR</h2>
        {profile.prStandard ? (
          <p className="mt-1 text-sm whitespace-pre-wrap">{profile.prStandard}</p>
        ) : (
          missing
        )}
      </section>
    </>
  );
}
