import swc from "unplugin-swc";
import { defineConfig } from "vitest/config";

// O esbuild do Vitest não emite metadados de decorators; o SWC emite (injeção de dependência do Nest).
export default defineConfig({
  plugins: [swc.vite({ module: { type: "es6" } })],
  test: {
    include: ["tests/**/*.test.ts"],
  },
});
