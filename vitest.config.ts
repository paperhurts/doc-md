import { defineConfig } from "vitest/config";
import { svelte } from "@sveltejs/vite-plugin-svelte";

export default defineConfig({
  plugins: [svelte()],
  test: {
    environment: "jsdom",
    // scripts/: checks on the repository itself, in plain JavaScript (they use Node)
    include: ["src/**/*.test.ts", "scripts/**/*.test.mjs"],
    globals: true,
  },
  resolve: {
    // Run Svelte in client (browser) mode under jsdom, not SSR mode
    conditions: ["browser"],
  },
});
