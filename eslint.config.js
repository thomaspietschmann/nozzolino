import { defineConfig, globalIgnores } from 'eslint/config';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';

export default defineConfig(
  globalIgnores([
    '**/dist/**',
    '**/build/**',
    '**/out/**',
    // Capacitor-generated web bundle (copied by `cap sync`, not source)
    'apps/mobile/android/app/src/main/assets/public/**',
    'eslint.config.js',
  ]),
  tseslint.configs.recommended,
  reactHooks.configs.flat.recommended,
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  }
);
