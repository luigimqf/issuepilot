export const dynamic = "force-dynamic";

/** Healthcheck do console (docker compose): responde sem sessão e sem redirecionar para o login. */
export function GET() {
  return Response.json({ status: "ok" });
}
