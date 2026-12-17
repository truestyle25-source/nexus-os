'use client';

import { useEffect, useState } from 'react';
import { api, API_URL, saveToken, clearToken } from '@/lib/api';
import { useRouter } from 'next/navigation';
import LoginCrew from '@/components/login/LoginCrew';
import { LoginCliente } from '@/components/club/LoginCliente';
import { clubApi } from '@/lib/club/api';
import { falhaIgnorada } from '@/lib/falha-ignorada';

export default function LoginPage() {
const router = useRouter();
const [tab, setTab] = useState<'entrar' | 'criar' | 'cliente'>('entrar');
// NEXUS CLUB: a aba "Sou cliente NEXUS" só aparece quando o clube está ligado no servidor.
const [clubeAtivo, setClubeAtivo] = useState(false);
useEffect(() => {
  let vivo = true;
  clubApi.status().then((s) => {
    if (!vivo) return;
    setClubeAtivo(!!s.habilitado);
    if (s.habilitado && new URLSearchParams(window.location.search).get('aba') === 'cliente') setTab('cliente');
  }).catch(falhaIgnorada('login/page'));
  return () => { vivo = false; };
}, []);
const [showSenha, setShowSenha] = useState(false);
const [showSenha2, setShowSenha2] = useState(false);

// Mantemos vazio durante a renderização inicial para evitar
// diferença entre HTML do servidor e HTML do navegador.
const [apiUrl, setApiUrl] = useState('');
const [editingApi, setEditingApi] = useState(false);
const [loading, setLoading] = useState(false);
const [error, setError] = useState('');
const [reacao, setReacao] = useState<{ tipo: 'ok' | 'erro'; n: number } | null>(null);
const reagir = (tipo: 'ok' | 'erro') => setReacao(r => ({ tipo, n: (r?.n ?? 0) + 1 }));

// Carrega a URL da API somente depois que o componente monta no navegador.
useEffect(() => {
setApiUrl(API_URL);

// Sessão antiga: token no localStorage mas sem o cookie nexus_auth
// (ex.: login feito antes do middleware existir). Renova o cookie
// e manda direto para o dashboard em vez de forçar novo login.
const token = localStorage.getItem('nexus_token');
if (token && token !== 'undefined' && token !== 'null' && token.trim() !== '') {
  try {
    saveToken(token);
    router.replace('/');
  } catch {
    clearToken();
  }
} else if (token) {
  clearToken();
}
}, []);

// Login form
const [email, setEmail] = useState('');
const [senha, setSenha] = useState('');

// Register form
const [form, setForm] = useState({
nomeEmpresa: '',
cnpj: '',
nomeResponsavel: '',
email: '',
senha: '',
confirmarSenha: '',
// Etapa B (SaaS): o ramo liga as categorias e o passo a passo certos no primeiro acesso.
ramo: '',
// 10/12/2026: aceite dos Termos de Uso e da Política de Privacidade (gravado no servidor).
aceiteTermos: false
});

const handleLogin = async (e: React.FormEvent) => {
e.preventDefault();
setError('');
setLoading(true);

try {
  const data = await api.login(email, senha);

  // Login em duas etapas ligado: pede o código do aplicativo antes de abrir a sessão.
  if (data?.precisaDoisFatores && data?.desafio) {
    setDesafio(data.desafio);
    setCodigo2fa('');
    return;
  }

  concluirLogin(data);
} catch (err: any) {
  reagir('erro');
  setError(
    err?.message || 'Não foi possível concluir a operação.'
  );
} finally {
  setLoading(false);
}

};

// Plano 0.5 — passo 2 do login em duas etapas.
const [desafio, setDesafio] = useState<string | null>(null);
const [codigo2fa, setCodigo2fa] = useState('');
const handleCodigo2fa = async (e: React.FormEvent) => {
e.preventDefault();
if (!desafio) return;
setError('');
setLoading(true);
try {
  const data = await api.loginDoisFatores(desafio, codigo2fa.trim());
  concluirLogin(data);
} catch (err: any) {
  reagir('erro');
  const msg = err?.message || 'Não foi possível concluir a operação.';
  setError(msg);
  if (/tempo para digitar/i.test(msg)) { setDesafio(null); setCodigo2fa(''); }
} finally {
  setLoading(false);
}
};

const concluirLogin = (data: any) => {
  if (!data?.token) {
    setError('Resposta de login inválida.');
    return;
  }

  const usuarioLogin = data.usuario || data.user;

  if (!usuarioLogin) {
    setError('Resposta de login inválida.');
    return;
  }

  saveToken(data.token); // grava nexus_token no localStorage + cookie nexus_auth do middleware
  localStorage.setItem(
    'nexus_companyId',
    usuarioLogin?.empresaId ||
      data.companyId ||
      data.company?.id ||
      ''
  );
  localStorage.setItem(
    'nexus_user',
    JSON.stringify(usuarioLogin)
  );

  reagir('ok');
  router.push('/');
};

const handleRegister = async (e: React.FormEvent) => {
e.preventDefault();
setError('');

if (form.senha !== form.confirmarSenha) {
  setError('Senhas não conferem');
  return;
}

if (form.senha.length < 8) {
  setError('A senha deve ter pelo menos 8 caracteres.');
  return;
}

if (!form.aceiteTermos) {
  setError('Para criar a conta, aceite os Termos de Uso e a Política de Privacidade.');
  return;
}

setLoading(true);

try {
  const data = await api.registerCompany(form);

  if (!data?.token) {
    setError('Resposta de cadastro inválida.');
    return;
  }

  const usuarioCadastro = data.usuario || data.user;

  if (!usuarioCadastro) {
    setError('Resposta de cadastro inválida.');
    return;
  }

  saveToken(data.token); // grava nexus_token no localStorage + cookie nexus_auth do middleware
  localStorage.setItem(
    'nexus_companyId',
    usuarioCadastro?.empresaId || data.companyId || ''
  );
  localStorage.setItem(
    'nexus_user',
    JSON.stringify(usuarioCadastro)
  );

  reagir('ok');
  router.push('/');
} catch (err: any) {
  reagir('erro');
  setError(
    err?.message || 'Não foi possível concluir a operação.'
  );
} finally {
  setLoading(false);
}

};

return ( <div className="min-h-screen w-full bg-[#0B0B18] flex flex-col items-center justify-center px-4 py-8 md:py-12 relative overflow-hidden selection:bg-[#7C3AED]/30">

  {/* glows de fundo */}
  <div className="pointer-events-none absolute inset-0">
    <div
      className="absolute top-[-20%] left-1/2 -translate-x-1/2 w-[1200px] h-[700px] rounded-full opacity-[0.22] blur-[90px]"
      style={{
        background:
          'radial-gradient(rgb(124, 92, 255) 0%, rgb(74, 46, 158) 25%, transparent 70%)'
      }}
    />

    <div
      className="absolute top-[-10%] left-1/2 -translate-x-1/2 w-[800px] h-[500px] rounded-full opacity-[0.15] blur-[80px]"
      style={{
        background:
          'radial-gradient(rgb(155, 140, 255) 0%, transparent 65%)'
      }}
    />
  </div>

  <div className="relative z-10 w-full max-w-[980px] grid grid-cols-1 items-center min-[860px]:grid-cols-[1.05fr_1fr] min-[860px]:gap-10">
  <div>
  {/* header */}
  <header className="relative z-10 w-full flex flex-col items-center gap-3 mb-1">
    <div className="flex items-center gap-3">
      <div className="w-9 h-9 rounded-[10px] bg-[#7C3AED] flex items-center justify-center shadow-[0_0_20px_rgba(124,92,255,0.5)]">
        <svg
          xmlns="http://www.w3.org/2000/svg"
          width="24"
          height="24"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="w-5 h-5 text-white fill-white"
        >
          <path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z" />
        </svg>
      </div>

      <span className="text-white font-bold text-[22px] tracking-tight">
        NEXUS OS
      </span>

      <span className="ml-1 px-2.5 py-0.5 rounded-full bg-[#1F1F2E] border border-[#2A2A3E] text-[10px] font-semibold tracking-widest text-[#8B8BA7]">
        V2.1
      </span>
    </div>

    <p className="text-[#8B8BA7] text-[13px] font-medium tracking-wide text-center">
      SaaS multi-tenant • Gestão completa da sua empresa
    </p>

  </header>

  <LoginCrew senhaVisivel={showSenha} reacao={reacao} />
  </div>

  {/* card principal */}
  <main className="relative z-10 w-full max-w-[480px] mx-auto">
    <div className="w-full rounded-[32px] bg-[#1A1A2E] border border-[#2A2A3E] shadow-[0_20px_60px_rgba(0,0,0,0.6),0_0_0_1px_rgba(42,42,62,0.5)_inset] overflow-hidden">

      {/* tabs */}
      <div className="p-2.5">
        <div className="flex bg-[#12121F] rounded-full p-1.5 border border-[#1E1E32]">
          <button
            type="button"
            onClick={() => setTab('entrar')}
            className={`flex-1 h-10 rounded-full text-[14px] font-semibold transition-all duration-300 flex items-center justify-center ${
              tab === 'entrar'
                ? 'bg-[#2A2A35] text-white shadow-[0_2px_8px_rgba(0,0,0,0.3)]'
                : 'text-[#8B8BA7] hover:text-[#A0A0BB]'
            }`}
          >
            Entrar
          </button>

          <button
            type="button"
            onClick={() => setTab('criar')}
            className={`flex-1 h-10 rounded-full text-[14px] font-semibold transition-all duration-300 flex items-center justify-center ${
              tab === 'criar'
                ? 'bg-[#2A2A35] text-white shadow-[0_2px_8px_rgba(0,0,0,0.3)]'
                : 'text-[#8B8BA7] hover:text-[#A0A0BB]'
            }`}
          >
            Criar conta
          </button>

          {clubeAtivo && (
            <button
              type="button"
              onClick={() => setTab('cliente')}
              className={`flex-1 h-10 rounded-full text-[13px] md:text-[14px] font-semibold transition-all duration-300 flex items-center justify-center whitespace-nowrap px-2 ${
                tab === 'cliente'
                  ? 'bg-[#2A2A35] text-[#C4B5FD] shadow-[0_2px_8px_rgba(0,0,0,0.3)]'
                  : 'text-[#8B8BA7] hover:text-[#A0A0BB]'
              }`}
            >
              ★ <span className="hidden sm:inline ml-1">Sou cliente NEXUS</span><span className="sm:hidden ml-1">Sou cliente</span>
            </button>
          )}
        </div>
      </div>

      {tab === 'cliente' ? (
        <LoginCliente />
      ) : tab === 'entrar' ? (
        <div className="px-7 md:px-8 pb-8 pt-2">
          <h1 className="text-white font-bold text-[26px] md:text-[28px] leading-tight tracking-tight">
            Bem-vindo ao NEXUS OS
          </h1>

          <p className="text-[#8B8BA7] text-[14px] mt-2 mb-7">
            Entre com suas credenciais para acessar sua conta
          </p>

          {error && (
            <div className="mb-5 bg-red-500/10 border border-red-500/30 text-red-400 text-[12px] p-3 rounded-xl">
              {error}
            </div>
          )}

          {desafio ? (
          <form action="#" onSubmit={handleCodigo2fa}>
            <div className="mb-5 rounded-[16px] bg-[#12121F] border border-[#2A2A3E] p-4 text-[13px] text-[#A0A0BB] leading-relaxed">
              Sua conta usa <span className="text-white font-semibold">login em duas etapas</span>. Abra o aplicativo autenticador no celular e digite o código de 6 dígitos do NEXUS OS. Sem o celular, use um dos códigos de recuperação.
            </div>
            <div className="mb-7">
              <label htmlFor="codigo-2fa" className="block text-[11px] font-semibold tracking-[0.14em] text-[#8B8BA7] mb-2.5 uppercase">
                Código *
              </label>
              <input
                id="codigo-2fa"
                value={codigo2fa}
                onChange={e => setCodigo2fa(e.target.value)}
                autoFocus
                required
                inputMode="text"
                autoComplete="one-time-code"
                maxLength={20}
                placeholder="000000"
                className="w-full h-[52px] rounded-[16px] bg-[#12121F] border border-[#2A2A3E] px-4 text-white text-[20px] tracking-[0.3em] text-center placeholder:text-[#4A4A6A] outline-none focus:border-[#7C3AED] focus:shadow-[0_0_0_3px_rgba(124,92,255,0.15)]"
              />
            </div>
            <button
              disabled={loading || codigo2fa.trim().length < 6}
              type="submit"
              className="w-full h-[52px] rounded-[16px] bg-[#7C3AED] hover:bg-[#6D4EFF] active:bg-[#6245E6] text-white font-semibold text-[15px] flex items-center justify-center gap-2.5 transition-all shadow-[0_8px_24px_rgba(124,92,255,0.35),0_0_0_1px_rgba(124,92,255,0.2)_inset] disabled:opacity-60"
            >
              {loading ? 'Conferindo...' : 'Confirmar e entrar'}
            </button>
            <div className="mt-6 text-center">
              <button
                type="button"
                onClick={() => { setDesafio(null); setCodigo2fa(''); setError(''); }}
                className="text-[13px] text-[#5A5A78] hover:text-[#8B8BA7] transition-colors"
              >
                Voltar e entrar com outra conta
              </button>
            </div>
          </form>
          ) : (
          <form action="#" onSubmit={handleLogin}>
            <div className="mb-5">
              <label className="block text-[11px] font-semibold tracking-[0.14em] text-[#8B8BA7] mb-2.5 uppercase">
                E-mail corporativo *
              </label>

              <div className="flex items-center rounded-[16px] bg-[#12121F] border border-[#2A2A3E] transition-all duration-200 focus-within:border-[#7C3AED] focus-within:shadow-[0_0_0_3px_rgba(124,92,255,0.15)]">
                <div className="pl-4 pr-3 text-[#5A5A78]">
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    width="24"
                    height="24"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="w-4 h-4"
                  >
                    <rect width="20" height="16" x="2" y="4" rx="2" />
                    <path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7" />
                  </svg>
                </div>

                <input
                  value={email}
                  onChange={e => setEmail(e.target.value)}
                  data-crew="email"
                  type="email"
                  required
                  placeholder="seu@email.com"
                  className="w-full h-[48px] bg-transparent text-white text-[14px] placeholder:text-[#4A4A6A] outline-none pr-4"
                />
              </div>
            </div>

            <div className="mb-5">
              <div className="flex items-center justify-between mb-2.5">
                <label className="block text-[11px] font-semibold tracking-[0.14em] text-[#8B8BA7] uppercase">
                  Senha *
                </label>
                <a
                  href="/esqueci-senha"
                  className="text-[12px] text-[#8B8BA7] hover:text-white underline underline-offset-4 decoration-[#3A3A55] hover:decoration-[#7C3AED] transition-colors"
                >
                  Esqueci minha senha
                </a>
              </div>

              <div className="flex items-center rounded-[16px] bg-[#12121F] border border-[#2A2A3E] transition-all duration-200 focus-within:border-[#7C3AED] focus-within:shadow-[0_0_0_3px_rgba(124,92,255,0.15)]">
                <div className="pl-4 pr-3 text-[#5A5A78]">
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    width="24"
                    height="24"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="w-4 h-4"
                  >
                    <rect width="18" height="11" x="3" y="11" rx="2" ry="2" />
                    <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                  </svg>
                </div>

                <input
                  value={senha}
                  onChange={e => setSenha(e.target.value)}
                  data-crew="senha"
                  type={showSenha ? 'text' : 'password'}
                  required
                  placeholder="••••••••"
                  className="w-full h-[48px] bg-transparent text-white text-[14px] placeholder:text-[#4A4A6A] outline-none"
                />

                <button
                  type="button"
                  onMouseDown={e => e.preventDefault()}
                  onClick={() => setShowSenha(!showSenha)}
                  className="pr-4 pl-2 text-[#5A5A78] hover:text-[#8B8BA7] transition-colors"
                >
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    width="24"
                    height="24"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="w-4 h-4"
                  >
                    <path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" />
                    <circle cx="12" cy="12" r="3" />
                  </svg>
                </button>
              </div>
            </div>

            <div className="mb-7">
              <label className="block text-[11px] font-semibold tracking-[0.14em] text-[#8B8BA7] mb-2.5 uppercase">
                API URL
              </label>

              <div className="flex items-center justify-between gap-3 rounded-[16px] bg-[#12121F] border border-[#2A2A3E] px-4 h-[44px]">
                {editingApi ? (
                  <input
                    value={apiUrl}
                    onChange={e => setApiUrl(e.target.value)}
                    className="bg-transparent text-[#8B8BA7] text-[12.5px] outline-none w-full border-b border-[#7C3AED]"
                    autoFocus
                  />
                ) : (
                  <span className="text-[#8B8BA7] text-[12.5px] truncate">
                    {apiUrl}
                  </span>
                )}

                <button
                  type="button"
                  onClick={() => {
                    if (editingApi) {
                      try {
                        const parsed = new URL(apiUrl.trim());
                        if (
                          (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
                          parsed.origin !== window.location.origin
                        ) {
                          localStorage.setItem('nexus_api_url', parsed.origin);
                          setApiUrl(parsed.origin);
                        }
                      } catch {
                        // Entrada inválida: mantém a URL atual.
                      }
                      setEditingApi(false);
                    } else {
                      setEditingApi(true);
                    }
                  }}
                  className="shrink-0 px-3.5 h-7 rounded-full bg-[#232330] border border-[#2E2E44] text-[#A0A0BB] text-[12px] font-medium hover:bg-[#2A2A3A] hover:text-white transition-all"
                >
                  {editingApi ? 'Salvar' : 'Editar'}
                </button>
              </div>
            </div>

            <button
              disabled={loading}
              type="submit"
              className="w-full h-[52px] rounded-[16px] bg-[#7C3AED] hover:bg-[#6D4EFF] active:bg-[#6245E6] text-white font-semibold text-[15px] flex items-center justify-center gap-2.5 transition-all shadow-[0_8px_24px_rgba(124,92,255,0.35),0_0_0_1px_rgba(124,92,255,0.2)_inset] disabled:opacity-60 group"
            >
              {loading
                ? 'Entrando...'
                : (
                  <>
                    Entrar no NEXUS OS
                    <span className="opacity-60 group-hover:opacity-100 group-hover:translate-x-0.5 transition-all">
                      →
                    </span>
                  </>
                )}
            </button>

            <div className="mt-6 text-center space-y-2.5">
              <p className="text-[13px] text-[#8B8BA7]">
                Ainda não possui uma conta?{' '}
                <button
                  type="button"
                  onClick={() => setTab('criar')}
                  className="text-white font-semibold hover:text-[#7C3AED] transition-colors"
                >
                  Criar conta
                </button>
              </p>

              <button
                type="button"
                onClick={() => setTab('criar')}
                className="text-[13px] text-[#5A5A78] hover:text-[#8B8BA7] transition-colors"
              >
                Primeira vez?{' '}
                <span className="text-[#8B8BA7] underline underline-offset-4 decoration-[#3A3A55] hover:decoration-[#7C3AED]">
                  Criar minha empresa
                </span>
              </button>
            </div>
          </form>
          )}
        </div>
      ) : (
        <div className="px-7 md:px-8 pb-8 pt-2">
          <h1 className="text-white font-bold text-[26px] md:text-[28px] leading-tight tracking-tight">
            Criar sua empresa
          </h1>

          <p className="text-[#8B8BA7] text-[14px] mt-2 mb-7">
            Preencha os dados para iniciar seu trial de 7 dias
          </p>

          {error && (
            <div className="mb-5 bg-red-500/10 border border-red-500/30 text-red-400 text-[12px] p-3 rounded-xl">
              {error}
            </div>
          )}

          <form action="#" onSubmit={handleRegister}>
            <div className="mb-4">
              <label className="block text-[11px] font-semibold tracking-[0.14em] text-[#8B8BA7] mb-2.5 uppercase">
                Nome da empresa *
              </label>

              <div className="flex items-center rounded-[16px] bg-[#12121F] border border-[#2A2A3E] transition-all focus-within:border-[#7C3AED] focus-within:shadow-[0_0_0_3px_rgba(124,92,255,0.15)]">
                <div className="pl-4 pr-3 text-[#5A5A78]">
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    width="24"
                    height="24"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="w-4 h-4"
                  >
                    <path d="M6 22V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v18Z" />
                    <path d="M6 12H4a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2" />
                    <path d="M18 9h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-2" />
                    <path d="M10 6h4" />
                    <path d="M10 10h4" />
                    <path d="M10 14h4" />
                    <path d="M10 18h4" />
                  </svg>
                </div>

                <input
                  value={form.nomeEmpresa}
                  onChange={e =>
                    setForm({
                      ...form,
                      nomeEmpresa: e.target.value
                    })
                  }
                  placeholder="Ex: Duarte Comércio LTDA"
                  required
                  className="w-full h-[48px] bg-transparent text-white text-[14px] placeholder:text-[#4A4A6A] outline-none pr-4"
                />
              </div>
            </div>

            <div className="mb-4">
              <label className="block text-[11px] font-semibold tracking-[0.14em] text-[#8B8BA7] mb-2.5 uppercase">
                Tipo de negócio
              </label>
              <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Tipo de negócio">
                {[
                  { id: 'MERCADO', nome: 'Mercado / padaria' },
                  { id: 'ROUPAS', nome: 'Roupas / calçados' },
                  { id: 'ALIMENTACAO', nome: 'Restaurante / lanchonete' },
                  { id: 'OUTRO', nome: 'Outro' },
                ].map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    role="radio"
                    aria-checked={form.ramo === r.id}
                    onClick={() => setForm({ ...form, ramo: r.id })}
                    className={`h-[44px] rounded-[14px] border text-[12.5px] font-medium transition-all ${form.ramo === r.id ? 'border-[#7C3AED] bg-[#7C3AED]/15 text-white' : 'border-[#2A2A3E] bg-[#12121F] text-[#8B8BA7] hover:border-[#3A3A55]'}`}
                  >
                    {r.nome}
                  </button>
                ))}
              </div>
            </div>

            <div className="mb-4">
              <label className="block text-[11px] font-semibold tracking-[0.14em] text-[#8B8BA7] mb-2.5 uppercase">
                CNPJ *
              </label>

              <div className="flex items-center rounded-[16px] bg-[#12121F] border border-[#2A2A3E] transition-all focus-within:border-[#7C3AED] focus-within:shadow-[0_0_0_3px_rgba(124,92,255,0.15)]">
                <div className="pl-4 pr-3 text-[#5A5A78]">
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    width="24"
                    height="24"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="w-4 h-4"
                  >
                    <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
                    <path d="M14 2v4a2 2 0 0 0 2 2h4" />
                    <path d="M10 9H8" />
                    <path d="M16 13H8" />
                    <path d="M16 17H8" />
                  </svg>
                </div>

                <input
                  value={form.cnpj}
                  onChange={e =>
                    setForm({
                      ...form,
                      cnpj: e.target.value
                    })
                  }
                  placeholder="00.000.000/0000-00"
                  required
                  className="w-full h-[48px] bg-transparent text-white text-[14px] placeholder:text-[#4A4A6A] outline-none pr-4"
                />
              </div>

              <p className="mt-2 text-[11px] text-[#5A5A78] leading-relaxed">
                Aceita com ou sem pontuação • Validado no backend
              </p>
            </div>

            <div className="mb-4">
              <label className="block text-[11px] font-semibold tracking-[0.14em] text-[#8B8BA7] mb-2.5 uppercase">
                Nome do responsável *
              </label>

              <div className="flex items-center rounded-[16px] bg-[#12121F] border border-[#2A2A3E] transition-all focus-within:border-[#7C3AED] focus-within:shadow-[0_0_0_3px_rgba(124,92,255,0.15)]">
                <div className="pl-4 pr-3 text-[#5A5A78]">
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    width="24"
                    height="24"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="w-4 h-4"
                  >
                    <path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" />
                    <circle cx="12" cy="7" r="4" />
                  </svg>
                </div>

                <input
                  value={form.nomeResponsavel}
                  onChange={e =>
                    setForm({
                      ...form,
                      nomeResponsavel: e.target.value
                    })
                  }
                  placeholder="Ex: Samuel Santos Duarte"
                  required
                  className="w-full h-[48px] bg-transparent text-white text-[14px] placeholder:text-[#4A4A6A] outline-none pr-4"
                />
              </div>
            </div>

            <div className="mb-4">
              <label className="block text-[11px] font-semibold tracking-[0.14em] text-[#8B8BA7] mb-2.5 uppercase">
                E-mail corporativo *
              </label>

              <div className="flex items-center rounded-[16px] bg-[#12121F] border border-[#2A2A3E] transition-all focus-within:border-[#7C3AED] focus-within:shadow-[0_0_0_3px_rgba(124,92,255,0.15)]">
                <div className="pl-4 pr-3 text-[#5A5A78]">
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    width="24"
                    height="24"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="w-4 h-4"
                  >
                    <rect width="20" height="16" x="2" y="4" rx="2" />
                    <path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7" />
                  </svg>
                </div>

                <input
                  value={form.email}
                  onChange={e =>
                    setForm({
                      ...form,
                      email: e.target.value
                    })
                  }
                  data-crew="email"
                  placeholder="contato@suaempresa.com"
                  type="email"
                  required
                  className="w-full h-[48px] bg-transparent text-white text-[14px] placeholder:text-[#4A4A6A] outline-none pr-4"
                />
              </div>
            </div>

            <div className="mb-4">
              <label className="block text-[11px] font-semibold tracking-[0.14em] text-[#8B8BA7] mb-2.5 uppercase">
                Senha *
              </label>

              <div className="flex items-center rounded-[16px] bg-[#12121F] border border-[#2A2A3E] transition-all focus-within:border-[#7C3AED] focus-within:shadow-[0_0_0_3px_rgba(124,92,255,0.15)]">
                <div className="pl-4 pr-3 text-[#5A5A78]">
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    width="24"
                    height="24"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="w-4 h-4"
                  >
                    <rect width="18" height="11" x="3" y="11" rx="2" ry="2" />
                    <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                  </svg>
                </div>

                <input
                  value={form.senha}
                  onChange={e =>
                    setForm({
                      ...form,
                      senha: e.target.value
                    })
                  }
                  data-crew="senha"
                  placeholder="Mínimo de 8 caracteres"
                  type={showSenha ? 'text' : 'password'}
                  required
                  className="w-full h-[48px] bg-transparent text-white text-[14px] placeholder:text-[#4A4A6A] outline-none"
                />

                <button
                  type="button"
                  onMouseDown={e => e.preventDefault()}
                  onClick={() => setShowSenha(!showSenha)}
                  className="pr-4 pl-2 text-[#5A5A78] hover:text-[#8B8BA7]"
                >
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    width="24"
                    height="24"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="w-4 h-4"
                  >
                    <path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" />
                    <circle cx="12" cy="12" r="3" />
                  </svg>
                </button>
              </div>
            </div>

            <div className="mb-6">
              <label className="block text-[11px] font-semibold tracking-[0.14em] text-[#8B8BA7] mb-2.5 uppercase">
                Confirmar senha *
              </label>

              <div className="flex items-center rounded-[16px] bg-[#12121F] border border-[#2A2A3E] transition-all focus-within:border-[#7C3AED] focus-within:shadow-[0_0_0_3px_rgba(124,92,255,0.15)]">
                <div className="pl-4 pr-3 text-[#5A5A78]">
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    width="24"
                    height="24"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="w-4 h-4"
                  >
                    <rect width="18" height="11" x="3" y="11" rx="2" ry="2" />
                    <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                  </svg>
                </div>

                <input
                  value={form.confirmarSenha}
                  onChange={e =>
                    setForm({
                      ...form,
                      confirmarSenha: e.target.value
                    })
                  }
                  placeholder="Repita a senha"
                  type={showSenha2 ? 'text' : 'password'}
                  required
                  className="w-full h-[48px] bg-transparent text-white text-[14px] placeholder:text-[#4A4A6A] outline-none"
                />

                <button
                  type="button"
                  onClick={() => setShowSenha2(!showSenha2)}
                  className="pr-4 pl-2 text-[#5A5A78] hover:text-[#8B8BA7]"
                >
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    width="24"
                    height="24"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="w-4 h-4"
                  >
                    <path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696" />
                    <circle cx="12" cy="12" r="3" />
                  </svg>
                </button>
              </div>
            </div>

            <label className="flex items-start gap-2.5 mb-4 text-[13px] text-[#8B8BA7] leading-relaxed cursor-pointer">
              <input
                type="checkbox"
                checked={form.aceiteTermos}
                onChange={e => setForm({ ...form, aceiteTermos: e.target.checked })}
                className="mt-[3px] w-4 h-4 accent-[#7C3AED] shrink-0"
              />
              <span>
                Li e aceito os{' '}
                <a href="https://www.nexusos.app.br/termos" target="_blank" rel="noopener noreferrer" className="text-white underline hover:text-[#A78BFA]">Termos de Uso</a>
                {' '}e a{' '}
                <a href="https://www.nexusos.app.br/privacidade" target="_blank" rel="noopener noreferrer" className="text-white underline hover:text-[#A78BFA]">Política de Privacidade</a>.
              </span>
            </label>

            <button
              disabled={loading}
              type="submit"
              className="w-full h-[52px] rounded-[16px] bg-[#7C3AED] hover:bg-[#6D4EFF] text-white font-semibold text-[15px] flex items-center justify-center gap-2.5 transition-all shadow-[0_8px_24px_rgba(124,92,255,0.35)] disabled:opacity-60"
            >
              {loading
                ? 'Criando...'
                : 'Criar conta e iniciar trial de 7 dias'}
            </button>

            <p className="mt-4 text-[11px] leading-relaxed text-[#5A5A78] text-center px-2">
              companyId gerado exclusivamente no backend • CNPJ normalizado • Senha com hash seguro • Trial 7 dias automático
            </p>

            <div className="mt-6 text-center">
              <p className="text-[13px] text-[#8B8BA7]">
                Já possui conta?{' '}
                <button
                  type="button"
                  onClick={() => setTab('entrar')}
                  className="text-white font-semibold hover:text-[#7C3AED] transition-colors"
                >
                  Entrar
                </button>
              </p>
            </div>
          </form>
        </div>
      )}
    </div>
  </main>
  </div>

  <div className="mt-8 flex justify-center relative z-10">
    <div className="h-px w-24 bg-gradient-to-r from-transparent via-[#2A2A3E] to-transparent" />
  </div>
</div>

);
}


