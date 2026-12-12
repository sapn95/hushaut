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
        setTimeout: 'readonly', clearTimeout: 'readonly', setInterval: 'readonly', clearInterval: 'readonly', structuredClone: 'readonly',
        AbortSignal: 'readonly', AbortController: 'readonly', Intl: 'readonly', ReadableStream: 'readonly', TextEncoder: 'readonly', setImmediate: 'readonly', Blob: 'readonly',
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
      globals: {
        document: 'readonly', location: 'readonly', window: 'readonly', fetch: 'readonly', navigator: 'readonly', caches: 'readonly',
        AbortController: 'readonly', crypto: 'readonly', btoa: 'readonly', atob: 'readonly', Notification: 'readonly', createImageBitmap: 'readonly', BarcodeDetector: 'readonly', Event: 'readonly', setTimeout: 'readonly', clearTimeout: 'readonly', DOMParser: 'readonly', history: 'readonly', indexedDB: 'readonly',
      },
    },
  },
  {
    // The service worker: its own globals, and VERSION, which the server puts
    // in front of the file when it serves it.
    files: ['public/sw.js'],
    languageOptions: {
      sourceType: 'script',
      globals: { self: 'readonly', caches: 'readonly', fetch: 'readonly', Response: 'readonly', URL: 'readonly', VERSION: 'readonly', indexedDB: 'readonly' },
    },
  },
  {
    // The modules the browser and the server share. They must run in both
    // places unchanged, so they get no Node global, no DOM global and no
    // import from node:. The globals of the blocks above are switched off here
    // and not left to no-undef alone, because the block for public/ scripts
    // hands out the DOM names. Intl and the language's own objects stay.
    files: ['public/lib/money.js', 'public/lib/split.js', 'public/lib/period.js', 'public/lib/repeat.js', 'public/lib/subscribe.js', 'public/lib/qrbill.js', 'public/lib/qrcode.js', 'public/lib/list.js', 'public/lib/list-meta.js', 'public/lib/list-symbols.js', 'public/lib/offline-queue.js'],
    languageOptions: {
      globals: Object.fromEntries([
        'process', 'console', 'Buffer', 'fetch', 'URL', 'URLSearchParams', 'Response', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'structuredClone',
        'AbortSignal', 'ReadableStream', 'TextEncoder', 'setImmediate', 'document', 'location', 'window', 'navigator', 'caches',
      ].map(name => [name, 'off'])),
    },
    rules: {
      'no-restricted-imports': ['error', { patterns: [{ group: ['node:*'], message: 'This file also runs in the browser.' }] }],
      'no-restricted-globals': ['error', ...['document', 'window', 'location', 'navigator', 'self', 'localStorage', 'sessionStorage', 'process', 'Buffer'].map(name => ({ name, message: 'This file also runs in the browser and on the server.' }))],
    },
  },
  {
    // Fakes implement async interfaces without needing to await anything.
    files: ['test/**/*.mjs', 'mcp/test/**/*.mjs'],
    rules: { 'require-await': 'off' },
  },
  // .claude/ holds tool worktrees, which are not part of this repository.
  { ignores: ['node_modules/', 'coverage/', '.claude/', '.data/'] },
];
