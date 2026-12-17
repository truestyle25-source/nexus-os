// ESLint do app (Fase 3 / A-01). Começa só AVISANDO: toda regra está em "warn",
// então o lint nunca quebra o CI nem o build. Regras viram "error" uma a uma depois.
import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTs from 'eslint-config-next/typescript';

const avisar = (configs) =>
  configs.map((c) =>
    c.rules
      ? { ...c, rules: Object.fromEntries(Object.entries(c.rules).map(([k, v]) => [k, Array.isArray(v) ? (v[0] === 'off' || v[0] === 0 ? v : ['warn', ...v.slice(1)]) : v === 'off' || v === 0 ? v : 'warn'])) }
      : c,
  );

export default [
  { ignores: ['.next/**', 'node_modules/**', 'out/**', 'test-results/**', 'playwright-report/**', 'next-env.d.ts', 'audit-test.js'] },
  ...avisar([...nextVitals, ...nextTs]),
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' }],
      'no-empty': ['warn', { allowEmptyCatch: false }],
    },
  },
];
