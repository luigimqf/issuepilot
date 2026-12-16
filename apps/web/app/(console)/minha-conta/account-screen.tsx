"use client";

import {
  LINKED_ACCOUNT_MESSAGES,
  type AccountLinkResult,
  type LinkedAccount,
} from "@issue-pilot/contracts";
import { Info, Plug } from "lucide-react";
import { useEffect, useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { Alert } from "@/components/ui/form";
import { ToastProvider, useToast } from "@/components/ui/toast";
import { linkedLabel } from "./account-options";
import { startLinkAction, unlinkAction } from "./actions";

const M = LINKED_ACCOUNT_MESSAGES;
const PROVIDER_NAMES: Record<LinkedAccount["provider"], string> = { jira: "Jira" };

interface Props {
  /** Nulo: a lista não pôde ser carregada; a tela mostra o aviso no lugar dela. */
  accounts: LinkedAccount[] | null;
  /** Volta do fornecedor (`?resultado=`). */
  result: AccountLinkResult | null;
}

export function AccountScreen(props: Props) {
  return (
    <ToastProvider>
      <Screen {...props} />
    </ToastProvider>
  );
}

function Screen({ accounts, result }: Props) {
  const toast = useToast();
  const [error, setError] = useState<string | null>(
    result === null || result === "vinculada" || result === "cancelado" ? null : M.results[result],
  );
  const [cancelled, setCancelled] = useState(result === "cancelado");
  const announced = useRef(false);

  // A URL perde a query para o aviso não se repetir ao recarregar.
  useEffect(() => {
    if (result === null || announced.current) return;
    announced.current = true;
    window.history.replaceState(null, "", "/minha-conta");
    if (result === "vinculada") toast(M.results.vinculada);
  }, [result, toast]);

  const report = (message: string | null) => {
    setCancelled(false);
    setError(message);
  };

  return (
    <>
      <h1 className="mb-2 text-xl font-semibold">Minha conta</h1>
      <p className="mb-5 max-w-[640px] text-muted-foreground">{M.lead}</p>

      {error && <Alert>{error}</Alert>}
      {cancelled && (
        <div
          role="status"
          className="mb-4 flex items-start gap-2 rounded-md border border-l-4 border-border border-l-primary px-4 py-3 text-sm"
        >
          <Info className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
          <div>{M.results.cancelado}</div>
        </div>
      )}

      {accounts === null ? (
        <Alert>{M.loadFailed}</Alert>
      ) : (
        <section aria-labelledby="contas-titulo" className="rounded-lg border border-border">
          <div className="border-b border-border px-4 py-3.5">
            <h2 id="contas-titulo" className="text-[15px] font-semibold">
              Contas vinculadas
            </h2>
          </div>
          {accounts.map((account) => (
            <AccountRow key={account.provider} account={account} report={report} />
          ))}
        </section>
      )}
    </>
  );
}

function AccountRow({
  account,
  report,
}: {
  account: LinkedAccount;
  report: (message: string | null) => void;
}) {
  const toast = useToast();
  const [confirming, setConfirming] = useState(false);
  const [pending, startTransition] = useTransition();
  const { provider, linked, available } = account;

  const link = () =>
    startTransition(async () => {
      report(null);
      const result = await startLinkAction(provider);
      if (result.ok) window.location.assign(result.data);
      else report(result.message);
    });

  const unlink = () =>
    startTransition(async () => {
      const result = await unlinkAction(provider);
      setConfirming(false);
      report(result.ok ? null : M.unlinkFailed);
      if (result.ok) toast(M.unlinked);
    });

  return (
    <div className="flex flex-wrap items-start gap-3 p-4 text-sm">
      <Plug className="mt-0.5 size-5 shrink-0 text-muted-foreground" aria-hidden />
      <div className="max-w-[640px] min-w-0 flex-1 basis-60">
        <h3 className="font-semibold">{PROVIDER_NAMES[provider]}</h3>
        <p className="mt-1 flex items-center gap-1.5">
          {linked && <span aria-hidden className="size-2 shrink-0 rounded-full bg-success" />}
          <span className="min-w-0 break-words">{linkedLabel(account)}</span>
        </p>
        {!linked && available && <p className="mt-1 text-xs text-muted-foreground">{M.linkHelp}</p>}
        {!available && (
          <p className="mt-1 flex items-start gap-1.5">
            <Info className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
            <span>{M.trackerNotConnected}</span>
          </p>
        )}
      </div>
      <div className="ml-auto flex flex-wrap gap-2 max-sm:ml-0 max-sm:pl-8">
        <Button
          variant={linked ? "outline" : "default"}
          disabled={!available || pending}
          onClick={link}
        >
          {linked ? M.replace : M.link}
        </Button>
        {linked && (
          <Button variant="outline" disabled={pending} onClick={() => setConfirming(true)}>
            {M.unlink}
          </Button>
        )}
      </div>

      <Dialog open={confirming} onOpenChange={setConfirming}>
        <DialogContent
          role="alertdialog"
          title={M.confirmUnlinkTitle}
          description={M.confirmUnlinkText}
        >
          <div className="flex justify-end gap-2 px-5 pt-4 pb-5">
            <DialogClose asChild>
              <Button variant="outline">Cancelar</Button>
            </DialogClose>
            <Button
              variant="outline"
              className="border-danger text-danger"
              disabled={pending}
              onClick={unlink}
            >
              {M.unlink}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
