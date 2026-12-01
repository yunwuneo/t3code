import { defineConfig } from "vite-plus";

export default defineConfig({
  pack: {
    entry: ["src/nodeServer.ts"],
    outDir: "dist",
    format: "esm",
    platform: "node",
    clean: true,
    sourcemap: false,
    deps: {
      alwaysBundle: () => true,
      onlyBundle: false,
    },
    outputOptions: {
      codeSplitting: false,
    },
  },
});
