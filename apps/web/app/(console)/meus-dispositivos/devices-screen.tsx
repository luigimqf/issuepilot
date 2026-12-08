"use client";

import type { CliToken } from "@issue-pilot/contracts";
import { Laptop, Terminal } from "lucide-react";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { Alert } from "@/components/ui/form";
import { ToastProvider, useToast } from "@/components/ui/toast";
import { formatDate, formatDateTime } from "@/lib/dates";
import { revokeDeviceAction } from "./actions";

// Textos do mockup aprovado (design/telas/meus-dispositivos.html).
const LEAD =
  "Computadores conectados à sua conta pelo /issue-pilot:login no Claude Code. Revogue um dispositivo que você não usa mais ou não reconhece.";
const REVOKE_FAILED = "Não foi possível revogar o dispositivo. Tente de novo.";
const REVOKED = "Dispositivo revogado.";
const NO_DEVICES = "Nenhum dispositivo conectado.";
const NEVER_USED = "Nunca usado";

export function DevicesScreen({ devices }: { devices: CliToken[] }) {
  return (
    <ToastProvider>
      <Screen devices={devices} />
    </ToastProvider>
  );
}

function Screen({ devices }: { devices: CliToken[] }) {
  const toast = useToast();
  const [revoking, setRevoking] = useState<CliToken | null>(null);
  const [failed, setFailed] = useState(false);
  const [pending, startTransition] = useTransition();

  function revoke(device: CliToken) {
    startTransition(async () => {
      const result = await revokeDeviceAction(device.id);
      setRevoking(null);
      setFailed(!result.ok);
      if (result.ok) toast(REVOKED);
    });
  }

  return (
    <>
      <h1 className="mb-2 text-xl font-semibold">Meus dispositivos</h1>
      <p className="mb-5 max-w-[640px] text-muted-foreground">{LEAD}</p>
      {failed && <Alert>{REVOKE_FAILED}</Alert>}

      <section aria-label="Dispositivos conectados" className="rounded-lg border border-border">
        {devices.length === 0 ? (
          <div className="px-4 py-8 text-center text-muted-foreground">
            <Terminal className="mx-auto mb-2 size-7" aria-hidden />
            <div className="font-medium text-foreground">{NO_DEVICES}</div>
            <div>Rode /issue-pilot:login no Claude Code para conectar um computador.</div>
          </div>
        ) : (
          // `relative`: o texto só para leitor de tela do cabeçalho é absoluto e, sem isto, escapa da área
          // rolável e a página ganha rolagem horizontal no celular.
          <div className="relative overflow-x-auto">
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="border-b border-border text-left text-xs text-muted-foreground">
                  <th className="px-4 py-2.5 font-medium">Dispositivo</th>
                  <th className="px-4 py-2.5 font-medium whitespace-nowrap">Conectado em</th>
                  <th className="px-4 py-2.5 font-medium whitespace-nowrap">Último uso</th>
                  <th className="hidden px-4 py-2.5 font-medium whitespace-nowrap sm:table-cell">
                    Expira em
                  </th>
                  <th className="px-4 py-2.5">
                    <span className="sr-only">Ações</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {devices.map((device) => (
                  <tr key={device.id} className="border-b border-border last:border-b-0">
                    <td className="px-4 py-2.5">
                      <div className="flex items-center gap-2.5">
                        <Laptop className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                        <div>
                          <div className="min-w-24 break-words">{device.label}</div>
                          {device.pluginVersion && (
                            <div className="text-xs text-muted-foreground">
                              Plugin {device.pluginVersion}
                            </div>
                          )}
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-2.5 whitespace-nowrap">
                      {formatDateTime(device.createdAt)}
                    </td>
                    <td className="px-4 py-2.5 whitespace-nowrap">
                      {device.lastUsedAt ? (
                        formatDateTime(device.lastUsedAt)
                      ) : (
                        <span className="text-muted-foreground">{NEVER_USED}</span>
                      )}
                    </td>
                    <td className="hidden px-4 py-2.5 whitespace-nowrap sm:table-cell">
                      {formatDate(device.expiresAt)}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <Button
                        variant="outline"
                        size="sm"
                        aria-label={`Revogar ${device.label}`}
                        onClick={() => setRevoking(device)}
                      >
                        Revogar
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <Dialog open={revoking !== null} onOpenChange={(open) => !open && setRevoking(null)}>
        <DialogContent
          role="alertdialog"
          title="Revogar dispositivo"
          description={
            revoking && (
              <>
                O computador <strong className="text-foreground">{revoking.label}</strong> vai
                precisar rodar /issue-pilot:login de novo para usar o Issue-Pilot. Deseja continuar?
              </>
            )
          }
        >
          <div className="flex justify-end gap-2 px-5 pt-4 pb-5">
            <DialogClose asChild>
              <Button variant="outline">Cancelar</Button>
            </DialogClose>
            <Button
              variant="outline"
              className="border-danger text-danger"
              disabled={pending}
              onClick={() => revoking && revoke(revoking)}
            >
              Revogar
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
