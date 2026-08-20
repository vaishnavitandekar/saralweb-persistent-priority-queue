'use strict';

/**
 * Minimal ESLint flat config. Kept intentionally small: this assignment is
 * about the data structure and persistence design, not linter tuning.
 * Run with: npx eslint .
 */
module.exports = [
  {
    files: ['**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'commonjs',
      globals: {
        require: 'readonly',
        module: 'readonly',
        process: 'readonly',
        __dirname: 'readonly',
        console: 'readonly',
      },
    },
    rules: {
      'no-unused-vars': 'warn',
      'no-var': 'error',
      eqeqeq: 'error',
      'prefer-const': 'warn',
      'no-console': 'off',
    },
  },
];
