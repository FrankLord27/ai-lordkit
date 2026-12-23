# ESLint y Prettier — Configuración Completa

---

## Instalación en el monorepo

```bash
# En la raíz del monorepo (ESLint 9+ flat config)
pnpm add -D -w \
  eslint \
  @eslint/js \
  typescript-eslint \
  prettier \
  eslint-config-prettier \
  eslint-plugin-unused-imports \
  husky \
  lint-staged
```

---

## Prettier — un solo archivo para todo el monorepo

```javascript
// .prettierrc.js (raíz del monorepo)
module.exports = {
  // Comillas simples — consistente con la mayoría del ecosistema TS
  singleQuote: true,
  // Punto y coma siempre
  semi: true,
  // Ancho de línea — 100 es más cómodo que 80 para TypeScript
  printWidth: 100,
  // Tabs de 2 espacios
  tabWidth: 2,
  useTabs: false,
  // Trailing comma en ES5 — más git diffs limpios al agregar elementos
  trailingComma: "es5",
  // Paréntesis en arrow functions con un solo parámetro
  arrowParens: "always",
  // Fin de línea LF — consistente entre Mac, Linux y Windows
  endOfLine: "lf",
};
```

```
# .prettierignore
node_modules
dist
.next
coverage
*.generated.ts
prisma/migrations
```

---

## ESLint 9+ (Flat Config `eslint.config.mjs`) — TypeScript + NestJS + React

> ESLint 9+ eliminó `.eslintrc.*` por defecto; usa **Flat Config** (`eslint.config.mjs`) con `typescript-eslint`.

```javascript
// packages/eslint-config/base.mjs — configuración base compartida (ESLint 9+ flat config)
import js from "@eslint/js";
import tseslint from "typescript-eslint";
import eslintConfigPrettier from "eslint-config-prettier";
import unusedImports from "eslint-plugin-unused-imports";

export const baseConfig = tseslint.config(
  js.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  {
    plugins: { "unused-imports": unusedImports },
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unused-vars": "off",
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/await-thenable": "error",
      "@typescript-eslint/no-misused-promises": "error",
      "unused-imports/no-unused-imports": "error",
      "unused-imports/no-unused-vars": [
        "warn",
        { varsIgnorePattern: "^_", argsIgnorePattern: "^_" },
      ],
      "no-console": "warn",
      "prefer-const": "error",
      "no-var": "error",
      eqeqeq: ["error", "always"],
      "no-nested-ternary": "error",
    },
  },
  eslintConfigPrettier,
);
```

```javascript
// apps/api/eslint.config.mjs — NestJS
import { baseConfig } from "@mystack/eslint-config/base";

export default [
  ...baseConfig,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      "@typescript-eslint/no-empty-function": "off",
    },
  },
];
```

```javascript
// apps/web/eslint.config.mjs — Next.js
import { baseConfig } from "@mystack/eslint-config/base";
import nextVitals from "eslint-config-next/core-web-vitals";

export default [...baseConfig, ...nextVitals];
```

---

## Pre-commit hooks — automatizar la calidad

```bash
# Configurar husky y lint-staged
npx husky init
echo "npx lint-staged" > .husky/pre-commit
echo "npx commitlint --edit \$1" > .husky/commit-msg
```

```javascript
// lint-staged.config.js — qué ejecutar en cada archivo antes del commit
module.exports = {
  // TypeScript y JavaScript — lint + format
  "**/*.{ts,tsx,js,jsx}": [
    "eslint --fix --max-warnings=0", // 0 warnings permitidos
    "prettier --write",
  ],
  // JSON, YAML, Markdown — solo format
  "**/*.{json,yml,yaml,md}": ["prettier --write"],
  // Schemas de Prisma — format
  "**/*.prisma": ["prettier --write"],
};
```

```javascript
// commitlint.config.js — validar mensajes de commit
module.exports = {
  extends: ["@commitlint/config-conventional"],
  rules: {
    // Tipos permitidos
    "type-enum": [
      2,
      "always",
      [
        "feat", // Nueva feature
        "fix", // Bug fix
        "refactor", // Refactoring sin feat ni fix
        "chore", // Build, deps, config
        "docs", // Documentación
        "test", // Tests
        "perf", // Performance
        "ci", // CI/CD
        "style", // Formateo (no lógica)
        "revert", // Revertir commit anterior
      ],
    ],
    "subject-case": [2, "always", "lower-case"],
    "subject-max-length": [2, "always", 72],
    "body-max-line-length": [2, "always", 100],
  },
};
```

---

## Scripts en package.json

```json
{
  "scripts": {
    "lint": "turbo run lint",
    "lint:fix": "turbo run lint -- --fix",
    "format": "prettier --write \"**/*.{ts,tsx,js,json,md,prisma}\"",
    "format:check": "prettier --check \"**/*.{ts,tsx,js,json,md,prisma}\"",
    "typecheck": "turbo run typecheck"
  }
}
```

---

## Integración con VS Code

```json
// .vscode/settings.json — compartir configuración del editor con el equipo
{
  "editor.formatOnSave": true,
  "editor.defaultFormatter": "esbenp.prettier-vscode",
  "editor.codeActionsOnSave": {
    "source.fixAll.eslint": "explicit",
    "source.organizeImports": "never" // ESLint ya ordena imports
  },
  "typescript.preferences.importModuleSpecifier": "relative",
  "typescript.updateImportsOnFileMove.enabled": "always",
  "[prisma]": {
    "editor.defaultFormatter": "Prisma.prisma"
  }
}
```

```json
// .vscode/extensions.json — extensiones recomendadas para el equipo
{
  "recommendations": [
    "esbenp.prettier-vscode",
    "dbaeumer.vscode-eslint",
    "Prisma.prisma",
    "bradlc.vscode-tailwindcss",
    "ms-azuretools.vscode-docker"
  ]
}
```
