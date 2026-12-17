// ESLint do servidor (Fase 3 / A-01). Começa só AVISANDO: toda regra está em "warn",
// então o lint nunca quebra o CI. Quando os avisos baixarem, regras viram "error" uma a uma.
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

const avisar = (configs) =>
  configs.map((c) => ({
    ...c,
    rules: Object.fromEntries(Object.entries(c.rules ?? {}).map(([k, v]) => [k, Array.isArray(v) ? ['warn', ...v.slice(1)] : v === 'off' || v === 0 ? v : 'warn'])),
  }));

export default [
  { ignores: ['dist/**', 'node_modules/**', 'coverage/**', 'prisma/**/*.sql'] },
  ...avisar([js.configs.recommended, ...tseslint.configs.recommended]),
  {
    rules: {
      // O código usa `any` de propósito nas rotas Fastify; avisar aqui só gera ruído.
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' }],
      // Erro engolido sem aviso (achado A-03): catch vazio sempre avisa.
      'no-empty': ['warn', { allowEmptyCatch: false }],
    },
  },
];
