import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { createApp } from "./app.js";

// Desenvolvimento: lê o .env da raiz (no docker compose e na AWS as variáveis já vêm do ambiente).
const rootEnv = resolve(import.meta.dirname, "../../../.env");
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const port = Number(process.env.API_PORT ?? 3001);

const app = await createApp();
await app.listen(port);
