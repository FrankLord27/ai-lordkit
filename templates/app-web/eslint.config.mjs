import { defineConfig } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTypeScript from 'eslint-config-next/typescript';
import typescript from 'typescript-eslint';
import { securityRules } from './scripts/eslint-security-rules.mjs';

export default defineConfig([
  {
    basePath: 'apps/web',
    files: ['**/*.{js,jsx,ts,tsx}'],
    extends: [...nextVitals, ...nextTypeScript],
  },
  {
    files: ['apps/api/**/*.{js,jsx,ts,tsx}', 'packages/**/*.{js,jsx,ts,tsx}', 'scripts/**/*.mjs'],
    extends: [...typescript.configs.recommended],
    plugins: {
      'template-security': {
        rules: securityRules,
      },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      'template-security/body-requires-zod-dto': 'error',
      'template-security/no-prisma-data-spread': 'error',
    },
  },
  {
    ignores: ['**/.next/**', '**/dist/**', '**/src/generated/**'],
  },
]);
