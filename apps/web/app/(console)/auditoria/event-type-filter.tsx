"use client";

import { AUDIT_EVENT_LABELS, AUDIT_MESSAGES, type AuditEventType } from "@issue-pilot/contracts";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { inputClass } from "@/components/ui/form";
import { cn } from "@/lib/cn";
import {
  AUDIT_TEXTS,
  EVENT_TYPE_OPTIONS,
  filterOptions,
  searchKey,
  selectedOptionIndex,
  TYPE_SEARCH_DEBOUNCE_MS,
} from "./audit-options";

/** O valor só muda depois de `delayMs` sem mudança: a lista não é refeita a cada tecla. */
function useDebounced<T>(value: T, delayMs: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return settled;
}

const labelOf = (value: AuditEventType | null) => (value ? AUDIT_EVENT_LABELS[value] : "");

/**
 * Filtro "Tipo de evento": campo de busca sobre os 68 tipos (pedido do Luigi em 2026-12-21). O valor escolhido
 * vai no campo oculto `name`; o texto digitado só filtra as opções. Segue o padrão combobox com lista do ARIA:
 * setas, Enter e Esc pelo teclado. Quem usa passa `key` com o tipo do endereço: filtro novo remonta o campo.
 */
export function EventTypeFilter({
  name,
  initial,
}: {
  name: string;
  initial: AuditEventType | null;
}) {
  const id = useId();
  const listId = `${id}-list`;
  const [selected, setSelected] = useState<AuditEventType | null>(initial);
  const [typed, setTyped] = useState(labelOf(initial));
  const [open, setOpen] = useState(false);
  const [marked, setMarked] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);

  const settled = useDebounced(typed, TYPE_SEARCH_DEBOUNCE_MS);
  // Com um tipo escolhido e o texto igual ao rótulo dele, a lista mostra todos (para trocar).
  const optionsFor = (text: string) => {
    const query = selected && searchKey(text) === searchKey(labelOf(selected)) ? "" : text;
    const matches = filterOptions(EVENT_TYPE_OPTIONS, query);
    return searchKey(query) === ""
      ? [{ value: "" as const, label: AUDIT_TEXTS.all }, ...matches]
      : matches;
  };
  const options = optionsFor(settled);
  // A lista encolhe quando a digitação assenta: a opção marcada nunca passa do fim.
  const active = Math.min(marked, Math.max(options.length - 1, 0));

  useEffect(() => {
    if (open) listRef.current?.children[active]?.scrollIntoView({ block: "nearest" });
  }, [open, active]);

  // A lista abre com a opção do tipo escolhido marcada: Enter em seguida não troca a escolha.
  const openList = () => {
    if (!open) setMarked(selectedOptionIndex(optionsFor(typed), selected));
    setOpen(true);
  };

  const choose = (value: AuditEventType | "") => {
    const next = value === "" ? null : value;
    setSelected(next);
    setTyped(labelOf(next));
    setOpen(false);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) return openList();
      if (options.length === 0) return;
      const step = event.key === "ArrowDown" ? 1 : -1;
      setMarked((active + step + options.length) % options.length);
    } else if (event.key === "Enter" && open) {
      // Enter com a lista aberta escolhe a opção, sem enviar o formulário. A digitação pode ainda não ter
      // assentado: a escolha usa o texto de agora.
      event.preventDefault();
      const current = typed === settled ? options : optionsFor(typed);
      const option = current[typed === settled ? active : 0];
      if (option) choose(option.value);
    } else if (event.key === "Escape" && open) {
      event.preventDefault();
      setOpen(false);
    }
  };

  // Saiu do campo sem escolher: o texto volta ao do tipo escolhido (ou vazio, se apagou tudo).
  const onBlur = () => {
    setOpen(false);
    if (typed.trim() === "") setSelected(null);
    setTyped((current) => (current.trim() === "" ? "" : labelOf(selected)));
  };

  const activeId = open && options[active] ? `${id}-option-${active}` : undefined;

  return (
    <div className="relative flex min-w-0 flex-1 flex-col gap-1 sm:flex-none">
      <label htmlFor={id} className="text-xs font-medium text-muted-foreground">
        {AUDIT_MESSAGES.filters.eventType}
      </label>
      <input
        id={id}
        type="text"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={activeId}
        autoComplete="off"
        placeholder={AUDIT_TEXTS.all}
        value={typed}
        onChange={(event) => {
          setTyped(event.target.value);
          setMarked(0);
          setOpen(true);
        }}
        onFocus={openList}
        onClick={openList}
        onBlur={onBlur}
        onKeyDown={onKeyDown}
        className={cn(inputClass, "sm:w-60")}
      />
      <input type="hidden" name={name} value={selected ?? ""} />
      <div
        hidden={!open}
        className="absolute top-full left-0 z-20 mt-1 w-full min-w-64 rounded-md border border-border bg-background p-1 shadow-lg"
      >
        <ul
          ref={listRef}
          id={listId}
          role="listbox"
          aria-label={AUDIT_MESSAGES.filters.eventType}
          hidden={options.length === 0}
          className="max-h-64 overflow-y-auto"
        >
          {options.map((option, index) => (
            <li
              key={option.value}
              id={`${id}-option-${index}`}
              role="option"
              aria-selected={index === active}
              // `mousedown` e não `click`: o campo não pode perder o foco antes da escolha.
              onMouseDown={(event) => {
                event.preventDefault();
                choose(option.value);
              }}
              // `mousemove` e não `mouseenter`: a lista que abre ou rola debaixo do mouse parado não troca a opção.
              onMouseMove={() => setMarked(index)}
              className={cn(
                "cursor-pointer rounded px-2 py-1.5 text-sm",
                index === active && "bg-muted",
              )}
            >
              {option.label}
            </li>
          ))}
        </ul>
        {options.length === 0 && <p className="px-2 py-1.5 text-sm">{AUDIT_TEXTS.noType}</p>}
      </div>
    </div>
  );
}
