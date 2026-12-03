// pnpm contract:check — valida contracts/openapi.yaml (YAML válido, $ref resolvendo, operationIds únicos).
import { loadOpenApi, OPENAPI_PATH, validateOpenApi } from "./openapi.js";

const errors = validateOpenApi(loadOpenApi());
if (errors.length > 0) {
  console.error(`Contrato inválido (${OPENAPI_PATH}):`);
  for (const error of errors) console.error(`  - ${error}`);
  process.exit(1);
}
console.log("Contrato válido: YAML ok e todas as $ref resolvem.");
