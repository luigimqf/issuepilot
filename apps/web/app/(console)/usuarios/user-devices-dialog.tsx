"use client";

import type { CliToken, User } from "@issue-pilot/contracts";
import { useEffect, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { Check } from "lucide-react";
import { Alert } from "@/components/ui/form";
import { formatDateTime } from "@/lib/dates";
import { listUserDevicesAction, revokeUserDeviceAction } from "./actions";

// Textos do mockup aprovado (design/telas/usuarios-e-papeis.html, estados "Dispositivos"; feature 007).
const REVOKE_FAILED = "Não foi possível revogar o dispositivo. Tente de novo.";

/**
 * Dispositivos (tokens de CLI) de uma pessoa do tenant, para quem tem `users.manage`: lista e revoga, com a
 * confirmação dentro do próprio diálogo.
 */
export function UserDevicesDialog({ user, onClose }: { user: User | null; onClose: () => void }) {
  const [devices, setDevices] = useState<CliToken[] | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<CliToken | null>(null);
  const [revoked, setRevoked] = useState(false);
  const [pending, startTransition] = useTransition();
  const userId = user?.id ?? null;

  useEffect(() => {
    setDevices(null);
    setFailure(null);
    setConfirming(null);
    setRevoked(false);
    if (!userId) return;
    let stale = false;
    void listUserDevicesAction(userId).then((result) => {
      if (stale) return;
      if (result.ok) setDevices(result.devices);
      else setFailure(result.message);
    });
    return () => {
      stale = true;
    };
  }, [userId]);

  function revoke(device: CliToken) {
    startTransition(async () => {
      const result = await revokeUserDeviceAction(device.id);
      setConfirming(null);
      if (!result.ok) {
        setRevoked(false);
        setFailure(REVOKE_FAILED);
        return;
      }
      setFailure(null);
      setDevices((current) => current?.filter((d) => d.id !== device.id) ?? null);
      // Dentro do diálogo: com ele aberto, o resto da página fica fora da árvore de acessibilidade.
      setRevoked(true);
    });
  }

  return (
    <Dialog open={user !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="w-[min(760px,calc(100%-2rem))]"
        title={user ? `Dispositivos de ${user.name}` : "Dispositivos"}
        description={
          user ? `Computadores que ${user.name} conectou pelo /issue-pilot:login.` : undefined
        }
      >
        <div className="px-5 py-4" aria-busy={devices === null && !failure}>
          {failure && <Alert>{failure}</Alert>}
          {revoked && (
            <div
              role="status"
              className="mb-4 flex items-center gap-2 rounded-md border border-l-4 border-border border-l-success px-4 py-3 text-sm"
            >
              <Check className="size-4 shrink-0 text-success" aria-hidden />
              Dispositivo revogado.
            </div>
          )}
          {devices?.length === 0 && (
            <p className="py-6 text-center text-muted-foreground">Nenhum dispositivo conectado.</p>
          )}
          {devices && devices.length > 0 && (
            <div className="relative overflow-x-auto">
              <table className="w-full border-collapse text-sm">
                <thead>
                  <tr className="border-b border-border text-left text-xs text-muted-foreground">
                    <th className="px-3 py-2 font-medium">Dispositivo</th>
                    <th className="px-3 py-2 font-medium whitespace-nowrap">Conectado em</th>
                    <th className="px-3 py-2 font-medium whitespace-nowrap">Último uso</th>
                    <th className="px-3 py-2">
                      <span className="sr-only">Ações</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {devices.map((device) => (
                    <tr key={device.id} className="border-b border-border last:border-b-0">
                      <td className="px-3 py-2">
                        <div className="min-w-24 break-words">{device.label}</div>
                        {device.pluginVersion && (
                          <div className="text-xs text-muted-foreground">
                            Plugin {device.pluginVersion}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap">
                        {formatDateTime(device.createdAt)}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap">
                        {device.lastUsedAt ? (
                          formatDateTime(device.lastUsedAt)
                        ) : (
                          <span className="text-muted-foreground">Nunca usado</span>
                        )}
                      </td>
                      <td className="px-3 py-2 text-right">
                        <Button
                          variant="outline"
                          size="sm"
                          aria-label={`Revogar ${device.label}`}
                          onClick={() => setConfirming(device)}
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

          {confirming && user && (
            <div
              role="alertdialog"
              aria-label="Confirmar revogação"
              className="mt-4 flex flex-wrap items-center gap-2 rounded-md border border-l-4 border-border border-l-warning px-4 py-3 text-sm"
            >
              <span className="min-w-[220px] flex-1">
                Revogar <strong>{confirming.label}</strong>? {user.name} vai precisar rodar
                /issue-pilot:login de novo neste computador.
              </span>
              <Button variant="outline" size="sm" onClick={() => setConfirming(null)}>
                Cancelar
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="border-danger text-danger"
                disabled={pending}
                onClick={() => revoke(confirming)}
              >
                Revogar
              </Button>
            </div>
          )}
        </div>
        <div className="flex justify-end px-5 pb-5">
          <DialogClose asChild>
            <Button variant="outline">Fechar</Button>
          </DialogClose>
        </div>
      </DialogContent>
    </Dialog>
  );
}
