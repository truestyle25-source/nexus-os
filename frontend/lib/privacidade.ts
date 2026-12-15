// Mascaramento de dados pessoais nas LISTAS (LGPD: mostrar só o necessário).
// O dado completo continua no cadastro (ao abrir/editar) e na busca: aqui só
// muda o que fica exposto numa tabela que qualquer pessoa ao lado vê.

const digitos = (v: string) => v.replace(/\D/g, '');

/** CPF 123.456.789-09 -> ***.456.789-**; CNPJ fica visível (é de empresa, é público). */
export function ocultarDocumento(v?: string | null): string {
  if (!v) return '—';
  const d = digitos(v);
  if (d.length === 11) return `***.${d.slice(3, 6)}.${d.slice(6, 9)}-**`;
  if (d.length === 14) return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12)}`;
  return d.length > 4 ? `${'*'.repeat(d.length - 4)}${d.slice(-4)}` : '****';
}

/** (48) 99903-9443 -> (48) *****-9443 */
export function ocultarTelefone(v?: string | null): string {
  if (!v) return '—';
  const d = digitos(v).replace(/^55(?=\d{10,11}$)/, '');
  if (d.length < 8) return '****';
  const ddd = d.length >= 10 ? `(${d.slice(0, 2)}) ` : '';
  return `${ddd}*****-${d.slice(-4)}`;
}

/** maria.souza@gmail.com -> m***@gmail.com */
export function ocultarEmail(v?: string | null): string {
  if (!v) return '—';
  const [usuario, dominio] = v.split('@');
  if (!dominio) return '***';
  return `${usuario.slice(0, 1)}***@${dominio}`;
}

/** Chave PIX na tela: CPF/telefone/e-mail mascarados; chave aleatória e CNPJ inteiros. */
export function ocultarChavePix(v?: string | null): string {
  if (!v) return '—';
  if (v.includes('@')) return ocultarEmail(v);
  const d = digitos(v);
  if (/^\+?\d[\d\s()-]+$/.test(v) && (d.length === 11 || d.length === 13) && v.trim().startsWith('+')) return ocultarTelefone(v);
  if (d.length === 11 && /^[\d.\-\s]+$/.test(v)) return ocultarDocumento(v);
  return v;
}
