// Log JSON estruturado, sem dados pessoais nem tokens (infra/README.md › Observabilidade).
type Level = "info" | "warn" | "error";

export function log(level: Level, message: string, fields: Record<string, unknown> = {}): void {
  const line = JSON.stringify({
    level,
    time: new Date().toISOString(),
    service: "worker",
    message,
    ...fields,
  });
  process[level === "info" ? "stdout" : "stderr"].write(`${line}\n`);
}
