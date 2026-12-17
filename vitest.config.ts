import { readFileSync } from "node:fs";
import { defineConfig } from "vitest/config";

// En producción Convex empaqueta los .wasm de Convex Auth (hash de contraseñas).
// En las pruebas se cargan como WebAssembly.Module con este pequeño plugin.
const wasmAsModule = {
  name: "wasm-as-module",
  enforce: "pre" as const,
  load(id: string) {
    if (!id.endsWith(".wasm")) return null;
    const b64 = readFileSync(id.split("?")[0]).toString("base64");
    return `const b = Uint8Array.from(atob("${b64}"), (c) => c.charCodeAt(0));\nexport default new WebAssembly.Module(b);`;
  },
};

export default defineConfig({
  plugins: [wasmAsModule],
  test: {
    environment: "edge-runtime",
    include: ["tests/**/*.test.ts"],
    server: { deps: { inline: ["convex-test", "@convex-dev/auth", "password-hash-wasm"] } },
  },
});
