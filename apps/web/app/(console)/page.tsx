import { loadMe } from "@/lib/me";

/** Tela inicial do tenant. A Saúde da configuração chega com a feature 008. */
export default async function HomePage() {
  const result = await loadMe();
  if (result.kind !== "ok") return null;
  const { me } = result;
  return (
    <div>
      <h1 className="text-xl font-semibold">{me.tenant.name}</h1>
      <p className="mt-1 text-muted-foreground">Olá, {me.user.name.split(" ")[0]}.</p>
    </div>
  );
}
