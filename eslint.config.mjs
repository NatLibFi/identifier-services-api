import eslint from '@eslint/js';
import perfectionist from 'eslint-plugin-perfectionist';
import tseslint from 'typescript-eslint';

export default [
  {
    files: ['**/*.{ts}'],
    ignores: ['node_modules'],
  },
  eslint.configs.recommended,
  ...tseslint.configs.strict,
  ...tseslint.configs.stylistic,
  {
    plugins: {
      perfectionist,
    },
    rules: {
      'no-unused-vars': 'off', // use only typescript variant
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          varsIgnorePattern: '^[A-Z_]',
          argsIgnorePattern: '^_',
        },
      ],
      'no-console': 'error',
      'perfectionist/sort-imports': [
        'error',
        {
          type: 'alphabetical',
          customGroups: [
            {
              groupName: 'shared-constants',
              elementNamePattern: ['constants'],
            },
            {
              groupName: 'shared-utils',
              elementNamePattern: ['utils'],
            },
          ],
          groups: [
            ['type-external'],
            ['builtin'],
            ['external'],
            ['shared-constants'],
            ['shared-utils'],
            ['parent', 'sibling'],
            ['named-type-parent', 'named-type-sibling'],
          ],
          newlinesBetween: 1,
        },
      ],
    },
  },
];
