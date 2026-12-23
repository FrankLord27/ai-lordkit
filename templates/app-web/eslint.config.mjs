import { defineConfig } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTypeScript from 'eslint-config-next/typescript';
import typescript from 'typescript-eslint';

export default defineConfig([
  {
    basePath: 'apps/web',
    files: ['**/*.{js,jsx,ts,tsx}'],
    extends: [...nextVitals, ...nextTypeScript],
  },
  {
    files: ['apps/api/**/*.{js,jsx,ts,tsx}', 'packages/**/*.{js,jsx,ts,tsx}'],
    extends: [...typescript.configs.recommended],
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
    },
  },
  {
    ignores: ['**/.next/**', '**/dist/**', '**/src/generated/**'],
  },
]);
