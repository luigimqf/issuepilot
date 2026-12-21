// Datas vêm da API em UTC e só aqui, na tela, viram America/Sao_Paulo.
const DATE_TIME = new Intl.DateTimeFormat("pt-BR", {
  timeZone: "America/Sao_Paulo",
  dateStyle: "short",
  timeStyle: "short",
});
const DATE = new Intl.DateTimeFormat("pt-BR", {
  timeZone: "America/Sao_Paulo",
  dateStyle: "short",
});

export const formatDateTime = (iso: string) => DATE_TIME.format(new Date(iso));
export const formatDate = (iso: string) => DATE.format(new Date(iso));

const TIME = new Intl.DateTimeFormat("pt-BR", {
  timeZone: "America/Sao_Paulo",
  timeStyle: "short",
});

/** Só a hora ("10:32"), para frases como "em 14/12/2026 às 10:32". */
export const formatTime = (iso: string) => TIME.format(new Date(iso));

const DATE_TIME_SECONDS = new Intl.DateTimeFormat("pt-BR", {
  timeZone: "America/Sao_Paulo",
  dateStyle: "short",
  timeStyle: "medium",
});

/** Com segundos, para a trilha de auditoria (eventos do mesmo minuto). */
export const formatDateTimeSeconds = (iso: string) => DATE_TIME_SECONDS.format(new Date(iso));
