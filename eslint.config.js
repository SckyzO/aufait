import js from '@eslint/js';
import { defineConfig, includeIgnoreFile } from 'eslint/config';
import tseslint from 'typescript-eslint';

const restrictImports = (regex, message) => ({
  'no-restricted-imports': ['error', { patterns: [{ regex, message }] }],
});

// no-restricted-imports does not see import().
const NO_DYNAMIC_IMPORT = {
  selector: 'ImportExpression',
  message: 'Use a static import: the layers are checked on those.',
};

const NO_CLOCK = 'The rules and the demo never read the clock: take `now` as a parameter.';

export default defineConfig(
  includeIgnoreFile(`${import.meta.dirname}/.gitignore`),
  {
    files: ['**/*.{js,ts,tsx}'],
    extends: [js.configs.recommended, tseslint.configs.recommended],
  },

  // Layers. When two blocks match a file, the last `no-restricted-imports` wins
  // and the others are dropped: each layer below also has to refuse node:sqlite.
  {
    files: ['src/**'],
    ignores: ['src/server/db/**'],
    rules: restrictImports('^node:sqlite$', 'Only src/server/db knows about SQLite.'),
  },
  {
    // Every layer imports this one, so whatever it imported would reach them all.
    files: ['src/shared/**'],
    rules: {
      ...restrictImports('^(?!\\./[^/]+$|zod$)', 'src/shared only imports itself and zod.'),
      'no-restricted-syntax': ['error', NO_DYNAMIC_IMPORT],
    },
  },
  {
    files: ['src/rules/**'],
    rules: restrictImports(
      '^(?!\\./[^/]+$|\\.\\./shared/[^/]+$)',
      'src/rules only imports src/shared and itself.'
    ),
  },
  {
    files: ['src/demo/**'],
    rules: restrictImports(
      '^(?!\\./[^/]+$|\\.\\./(shared|rules)/[^/]+$)',
      'src/demo only imports src/shared, src/rules and itself.'
    ),
  },
  {
    files: ['src/web/**'],
    rules: restrictImports(
      '^node:|^[./].*/(server|rules|demo)(/|$)',
      'src/web only imports src/shared, itself and browser packages.'
    ),
  },
  {
    files: ['src/rules/**', 'src/demo/**'],
    rules: {
      'no-restricted-globals': ['error', { name: 'performance', message: NO_CLOCK }],
      'no-restricted-properties': [
        'error',
        { object: 'Date', property: 'now', message: NO_CLOCK },
        { object: 'Temporal', property: 'Now', message: NO_CLOCK },
      ],
      'no-restricted-syntax': [
        'error',
        { selector: 'NewExpression[callee.name="Date"][arguments.length=0]', message: NO_CLOCK },
        { selector: 'CallExpression[callee.name="Date"]', message: NO_CLOCK },
        NO_DYNAMIC_IMPORT,
      ],
    },
  }
);
