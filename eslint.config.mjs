import js from "@eslint/js";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";

export default tseslint.config(
  {
    // generated / vendored trees are not ours to lint
    ignores: [
      "**/dist/**", "**/dist-static/**", "**/build/**", "**/node_modules/**", "**/*.d.ts", "**/coverage/**",
      "**/migrations/**/*.cjs", "**/migrations/**/*.js",
      // Capacitor generates the whole native project; Gradle/Groovy/XML is not TS
      "apps/mobile/android/**",
      // Unity WebGL loader is a generated vendor file
      "apps/aviator-crash/public/unity/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-unused-vars": ["warn", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "no-console": "off"
    }
  },
  {
    // build-time configs (tailwind/postcss/vite) are CommonJS, not ESM.
    // Must come after the TS recommended presets so no-require-imports is off.
    files: ["**/*.cjs"],
    languageOptions: { sourceType: "commonjs", globals: { module: "writable", require: "readonly", process: "readonly" } },
    rules: { "@typescript-eslint/no-require-imports": "off" }
  },
  {
    // Node scripts that live beside a browser app (Capacitor manifest overlay):
    // ESM, but the Node globals are not browser globals.
    files: ["apps/mobile/scripts/**/*.mjs"],
    languageOptions: { globals: { process: "readonly", console: "readonly" } }
  },
  {
    // Aviator bot is a CommonJS Node.js project, not TypeScript.
    files: ["services/aviator-bot/**/*.js"],
    languageOptions: { sourceType: "commonjs", globals: { module: "writable", require: "readonly", process: "readonly", console: "readonly" } },
    rules: { "@typescript-eslint/no-require-imports": "off", "no-undef": "off" }
  },
  {
    // Aviator crash CommonJS config files.
    files: ["apps/aviator-crash/config-overrides.js", "apps/aviator-crash/tailwind.config.js"],
    languageOptions: { sourceType: "commonjs", globals: { module: "writable", require: "readonly", process: "readonly", console: "readonly" } },
    rules: { "@typescript-eslint/no-require-imports": "off", "no-undef": "off" }
  },
  {
    // Aviator crash source is integrated third-party code; keep style rules permissive.
    files: ["apps/aviator-crash/src/**/*.{ts,tsx}"],
    rules: {
      "prefer-const": "off",
      "no-extra-boolean-cast": "off",
      "@typescript-eslint/no-unused-expressions": "off",
    }
  },
  {
    // hook correctness in the React app + shared UI package
    files: ["apps/**/*.{ts,tsx}", "packages/ui/**/*.{ts,tsx}"],
    plugins: { "react-hooks": reactHooks },
    rules: { ...reactHooks.configs.recommended.rules }
  }
);
