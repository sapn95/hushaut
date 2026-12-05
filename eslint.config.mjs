import js from '@eslint/js';

export default [
  js.configs.recommended,
  {
    files: ['**/*.mjs', '**/*.js'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
      globals: {
        process: 'readonly', console: 'readonly', Buffer: 'readonly',
        fetch: 'readonly', URL: 'readonly', URLSearchParams: 'readonly', Response: 'readonly',
        setTimeout: 'readonly', clearTimeout: 'readonly', structuredClone: 'readonly',
        AbortSignal: 'readonly', Intl: 'readonly', ReadableStream: 'readonly', TextEncoder: 'readonly', setImmediate: 'readonly',
      },
    },
    rules: {
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', caughtErrors: 'none' }],
      eqeqeq: ['error', 'smart'],
      'no-var': 'error',
      'prefer-const': 'error',
      'no-return-await': 'error',
      'require-await': 'error',
    },
  },
  {
    // Runs in the browser, not in node.
    files: ['public/**/*.js'],
    languageOptions: {
      sourceType: 'module',
      globals: { document: 'readonly', location: 'readonly', window: 'readonly', fetch: 'readonly', navigator: 'readonly', caches: 'readonly' },
    },
  },
  {
    // The service worker: its own globals, and VERSION, which the server puts
    // in front of the file when it serves it.
    files: ['public/sw.js'],
    languageOptions: {
      sourceType: 'script',
      globals: { self: 'readonly', caches: 'readonly', fetch: 'readonly', Response: 'readonly', URL: 'readonly', VERSION: 'readonly' },
    },
  },
  {
    // Fakes implement async interfaces without needing to await anything.
    files: ['test/**/*.mjs'],
    rules: { 'require-await': 'off' },
  },
  // .claude/ holds tool worktrees, which are not part of this repository.
  { ignores: ['node_modules/', 'coverage/', '.claude/', '.data/'] },
];
