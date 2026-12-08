import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type { NextConfig } from "next";

// Desenvolvimento: o .env fica na raiz do monorepo (o Next só lê o da própria pasta).
const rootEnv = resolve(import.meta.dirname, "../../.env");
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // O proxy (proxy.ts) guarda o corpo do pedido até este limite (padrão 10 MB) e corta o resto: o envio à
  // base de conhecimento aceita arquivos de até 20 MB, mais os campos do multipart.
  experimental: { proxyClientMaxBodySize: "22mb" },
};

export default nextConfig;
