import { z } from "zod";

/** GET /health — operationId getHealth (contracts/openapi.yaml). */
export const healthResponseSchema = z.object({
  status: z.string(),
});

export type HealthResponse = z.infer<typeof healthResponseSchema>;
