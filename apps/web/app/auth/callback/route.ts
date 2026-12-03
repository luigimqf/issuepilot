import { handleAuth } from "@workos-inc/authkit-nextjs";

/** Retorno do AuthKit (WORKOS_REDIRECT_URI): grava a sessão e volta para o console. */
export const GET = handleAuth({ returnPathname: "/" });
