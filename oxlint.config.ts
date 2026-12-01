import cloudflare from "@cloudflare/oxlint-config";
import { defineConfig } from "oxlint";

export default defineConfig({
  extends: [cloudflare],
  env: cloudflare.env,
  plugins: ["node"],
  jsPlugins: [
    { name: "anti-slop", specifier: "./tools/oxlint/anti-slop/index.ts" },
    { name: "anti-slop-effect", specifier: "./tools/oxlint/anti-slop/effect/index.ts" }
  ],
  categories: {
    correctness: "error",
    suspicious: "error",
    perf: "error"
  },
  rules: {
    // Tune native rules
    // Import rules
    "typescript/no-import-type-side-effects": "error",
    "import/no-duplicates": "error",
    "import/no-self-import": "error",
    "import/no-empty-named-blocks": "error",
    "import/no-unassigned-import": [
      "error",
      {
        allow: ["**/*.css"]
      }
    ],
    // TypeScript cleanup
    "typescript/no-unnecessary-type-assertion": "error",
    "typescript/no-unnecessary-type-constraint": "error",
    "typescript/no-useless-empty-export": "error",
    // Code quality
    "eslint/no-console": "warn",
    "eslint/no-var": "error",
    "eslint/no-useless-constructor": "error",
    "unicorn/no-abusive-eslint-disable": "error",
    "eslint/no-unneeded-ternary": "error",
    "eslint/no-useless-concat": "error",
    "oxc/misrefactored-assign-op": "error",
    // Unicorn
    "unicorn/prefer-array-flat-map": "error",
    "unicorn/no-accessor-recursion": "error",
    "oxc/no-map-spread": "off",
    "eslint/object-shorthand": "off",
    "eslint/no-shadow": "off",
    "eslint/no-unused-vars": "off",
    "eslint/require-yield": "off",
    "eslint/no-fallthrough": "off",
    "eslint/no-await-in-loop": "off",
    "unicorn/no-new-array": "off",
    "unicorn/consistent-function-scoping": "off",
    "unicorn/no-array-sort": "off",
    "unicorn/no-array-reverse": "off",
    "unicorn/require-post-message-target-origin": "off",
    "unicorn/prefer-add-event-listener": "off",
    "unicorn/prefer-set-has": "off",
    "no-underscore-dangle": "off",
    "typescript/no-explicit-any": "off",
    "typescript/no-empty-interface": "off",
    "typescript/ban-ts-comment": "off",
    "typescript/no-namespace": "off",
    "typescript/no-non-null-assertion": "off",
    "typescript/no-dynamic-delete": "off",
    "typescript/no-invalid-void-type": "off",
    "typescript/no-unsafe-function-type": "off",
    "typescript/unified-signatures": "off",
    "typescript/no-empty-object-type": "off",
    "typescript/no-confusing-non-null-assertion": "off",
    "typescript/array-type": [
      "error",
      {
        default: "generic",
        readonly: "generic"
      }
    ],
    "typescript/no-unused-vars": [
      "error",
      {
        argsIgnorePattern: "^_",
        varsIgnorePattern: "^_"
      }
    ],
    "oxc/no-accumulating-spread": "error",
    // The pinned tsrs backend cannot run this rule enabled by the correctness category.
    "typescript/no-unsafe-class-instance-assignment": "off",
    "vitest/no-standalone-expect": ["error", { additionalTestBlockFunctions: ["it.effect", "it.live"] }],
    "vitest/valid-expect": ["error", { maxArgs: 2 }],
    // Local rules.
    "anti-slop/no-module-mocking": "error",
    "anti-slop/no-runtime-typeof": "error",
    "anti-slop/no-shape-in-symbol-names": "error",
    "anti-slop/no-unknown-parameters": "error",
    "anti-slop/require-readable-spacing": "error",
    "anti-slop/require-safety-comment-for-type-assertion": "error",
    // Local Effect rules.
    "anti-slop-effect/no-manual-effect-error-tag": "error",
    "anti-slop-effect/no-manual-tag-comparison": "error",
    "anti-slop-effect/no-manual-tagged-construction": "error",
    "anti-slop-effect/no-service-constructor-imports": "error",
    "anti-slop-effect/prefer-effect-match": "error"
  },
  ignorePatterns: [
    ...cloudflare.ignorePatterns,
    "**/dist",
    "**/build",
    "**/*.tsbuildinfo",
    "**/.*",
    "!.changeset",
    "!.changeset/**/*",
    "!.github",
    "!.github/**/*",
    "!.gitignore",
    "oxlint.config.ts",
    "!oxfmtrc.json",
    "packages/devtools/src/lib/components/ui/**/*",
    "tools/oxlint/anti-slop/**"
  ],
  overrides: [
    {
      files: ["packages/devtools/**/*.svelte"],
      env: { svelte: true },
      rules: { "import/no-namespace": ["error", { ignore: ["#lib/components/ui/**"] }] }
    },
    {
      // Match the runtime import emitted by the client generator.
      files: ["packages/adapter/rabbitmq/test/fixtures/generated.ts"],
      rules: { "import/no-namespace": ["error", { ignore: ["signalgraph/runtime"] }] }
    },
    {
      // A lint-only checkout can lack generated clients and built Devtools declarations.
      files: ["examples/adapter-cloudflare/alchemy.run.ts", "examples/adapter-cloudflare/src/worker.ts"],
      rules: { "typescript/no-unsafe-argument": "off" }
    },
    {
      files: [
        "examples/adapter-cloudflare/src/worker.ts",
        "examples/{adapter-rabbitmq,otel}/src/{handlers,publish}.ts"
      ],
      rules: {
        "typescript/no-unsafe-assignment": "off",
        "typescript/no-unsafe-call": "off",
        "typescript/no-unsafe-member-access": "off"
      }
    },
    {
      // TypeScript's noImplicitReturns handles exhaustive switches and Effect failure paths.
      files: ["packages/**/*"],
      rules: { "typescript/consistent-return": "off" }
    },
    {
      // Defer the remaining package findings after the readability changes.
      files: ["packages/**/*"],
      rules: {
        "typescript/no-unnecessary-type-arguments": "off",
        "typescript/no-unnecessary-type-parameters": "off",
        "typescript/no-unsafe-assignment": "off",
        "typescript/no-unsafe-call": "off",
        "typescript/no-unsafe-return": "off",
        "unicorn/catch-error-name": "off",
        "unicorn/no-empty-file": "off",
        "unicorn/no-useless-spread": "off",
        "unicorn/prefer-string-raw": "off",
        "unicorn/prefer-string-replace-all": "off",
        "unicorn/text-encoding-identifier-case": "off",
        "vitest/require-mock-type-parameters": "off"
      }
    },
    {
      files: ["**/{test}"],
      rules: {
        "eslint/no-console": "off"
      }
    }
  ]
});
