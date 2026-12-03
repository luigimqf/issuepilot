# ADR-0003 — Onde vive a spec

- **Status:** aceita
- **Data:** 2026-12-01
- **Decisor:** Luigi

## Contexto

A spec precisa ser revisável pelo dev junto do código, versionada, e também visível no console e na auditoria.

## Opções consideradas

| Opção | Prós | Contras |
|---|---|---|
| A — Só no repositório | Revisão no PR; versionada pelo Git | Console e auditoria não enxergam; sem trilha central |
| B — Só no backend | Fonte única; auditável | Dev perde a spec ao lado do código; a IA precisa buscá-la a cada passo |
| C — Nos dois, com sincronização | Melhor dos dois | Precisa de regra de precedência e de detecção de divergência |

## Decisão

Escolhemos **C**: arquivos versionados no repositório em `.issue-pilot/specs/<issue-key>/spec.md` + `plan.json`, e uma cópia de cada versão no backend (`spec_versions`, `plan_tasks`), enviada via `save_spec`.

Regra de precedência: o **backend é a referência para auditoria e para o estado da pipeline**; cada `save_spec` grava uma versão imutável com o hash do conteúdo. O plugin recusa avançar se o arquivo local divergir da última versão registrada, e oferece salvar como nova versão (passando pelo `rule-guardian`) ou restaurar a do backend.

## Consequências

- **Positivas:** spec revisada no PR e auditável no console.
- **Negativas / riscos aceitos:** edições manuais no arquivo local precisam ser detectadas por hash.
- **O que precisaria acontecer para revermos:** execução server-side dos agentes (ADR-0002 revisado).
