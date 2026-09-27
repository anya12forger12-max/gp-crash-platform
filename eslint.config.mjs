import js from "@eslint/js";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";

export default tseslint.config(
  {
    // generated / vendored trees are not ours to lint
    ignores: [
      "**/dist/**", "**/build/**", "**/node_modules/**", "**/*.d.ts", "**/coverage/**",
      "**/migrations/**/*.cjs", "**/migrations/**/*.js",
      // Capacitor generates the whole native project; Gradle/Groovy/XML is not TS
      "apps/mobile/android/**",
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
    // hook correctness in the React app + shared UI package
    files: ["apps/**/*.{ts,tsx}", "packages/ui/**/*.{ts,tsx}"],
    plugins: { "react-hooks": reactHooks },
    rules: { ...reactHooks.configs.recommended.rules }
  }
);
