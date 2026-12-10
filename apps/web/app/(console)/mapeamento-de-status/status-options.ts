// Opções do seletor de status da tela Mapeamento de status. Sem "use client": o teste importa daqui.
import type { IssueTrackerStatus } from "@issue-pilot/contracts";

export interface StatusOption {
  id: string;
  /** Nome do status, gravado no mapeamento. */
  name: string;
  /** Texto da opção: status de um só projeto do Jira leva a chave do projeto (spec 002). */
  label: string;
}

/**
 * Status que o Jira lista, mais o status salvo na linha quando o Jira não o lista (ou está fora): ele
 * continua visível. No padrão da empresa a lista é a do site inteiro, e o site pode ter dois status com o
 * mesmo nome, de projetos diferentes; a chave do projeto é o que os separa.
 */
export function statusOptions(
  statuses: readonly IssueTrackerStatus[],
  saved: { externalStatus: string | null; externalStatusName: string | null },
): StatusOption[] {
  const options: StatusOption[] = [];
  for (const status of statuses) {
    if (!status.id || !status.name) continue;
    options.push({
      id: status.id,
      name: status.name,
      label: status.projectKey ? `${status.name} (projeto ${status.projectKey})` : status.name,
    });
  }
  if (saved.externalStatus && !options.some((option) => option.id === saved.externalStatus)) {
    const name = saved.externalStatusName ?? saved.externalStatus;
    options.push({ id: saved.externalStatus, name, label: name });
  }
  return options;
}
