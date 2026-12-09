import { defineConfig } from "vite-plus";

export default defineConfig({
  fmt: {
    ignorePatterns: [
      "pi-opencode-supervisor-architecture-and-plan.md",
      "packages/pi-extension/vendor/**",
    ],
  },
  lint: {
    ignorePatterns: ["packages/pi-extension/vendor/**"],
    jsPlugins: [{ name: "vite-plus", specifier: "vite-plus/oxlint-plugin" }],
    rules: { "vite-plus/prefer-vite-plus-imports": "error" },
    options: { typeAware: true, typeCheck: true },
  },
  run: {
    cache: true,
  },
});
