import js from '@eslint/js';
import globals from 'globals';

// Globais que o Foundry VTT injeta no navegador (o módulo roda dentro do VTT).
const foundryGlobals = Object.fromEntries(
  [
    'game',
    'Hooks',
    'ui',
    'foundry',
    'CONFIG',
    'CONST',
    'canvas',
    'Actor',
    'Item',
    'ChatMessage',
    'Roll',
    'Dialog',
    'Handlebars',
    'fromUuid',
    'randomID',
    'duplicate',
  ].map((name) => [name, 'readonly']),
);

// Parâmetro/variável com prefixo _ é intencionalmente não usado (assinatura de hook).
const RULES = {
  'no-useless-assignment': 'error',
  'no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
};

export default [
  { ignores: ['node_modules/**', 'dist/**', 'packs/**', 'SISTEMA*/**', 'module.zip'] },
  js.configs.recommended,
  {
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: { ...globals.browser, ...foundryGlobals },
    },
    rules: RULES,
  },
  {
    // Testes e scripts rodam no Node (global, Buffer...), não dentro do VTT.
    files: ['**/*.spec.js', '**/*.test-support.js', 'vite.config.js', 'scripts/**'],
    languageOptions: { globals: { ...globals.browser, ...globals.node, ...foundryGlobals } },
  },
  {
    // Só estes arquivos ligam o código comum ao sistema de jogo (src/systems/);
    // o resto de src/ não conhece nenhum, e um sistema não conhece o outro.
    files: ['src/*.js'],
    ignores: ['**/*.spec.js', 'src/index.js', 'src/sync-manager.js', 'src/compendium-sync.js'],
    rules: { 'no-restricted-imports': ['error', { patterns: [{ regex: '/systems/', message: 'Código comum não importa sistema de jogo.' }] }] },
  },
  {
    files: ['src/systems/dnd5e/**'],
    rules: { 'no-restricted-imports': ['error', { patterns: [{ regex: '/daggerheart/', message: 'Um sistema de jogo não importa o outro.' }] }] },
  },
  {
    files: ['src/systems/daggerheart/**'],
    rules: { 'no-restricted-imports': ['error', { patterns: [{ regex: '/dnd5e/', message: 'Um sistema de jogo não importa o outro.' }] }] },
  },
  {
    // Cópia idêntica nos três repos; não vale divergir só por causa de um regex de teste.
    files: ['scripts/sync-version.node-test.mjs'],
    rules: { 'no-regex-spaces': 'off' },
  },
];
