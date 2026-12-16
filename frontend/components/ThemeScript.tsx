// NEXUS OS — script BLOQUEANTE de tema.
//
// Roda dentro de <head>, antes de o navegador pintar qualquer pixel, para
// que um usuário com tema claro nunca veja um "flash" escuro ao abrir o app.
// Por isso é uma <script dangerouslySetInnerHTML> e não um useEffect: um
// efeito React só roda depois da hidratação, tarde demais.
//
// O corpo é uma cópia mínima e autocontida de `lib/theme.ts` (que é
// TypeScript e não roda no navegador). Mantemos as duas em sincronia: se
// você mudar a forma de ler a preferência, mude aqui também.

import { CHAVE_APARENCIA, APARENCIA_PADRAO, COR_PRINCIPAL_POR_TEMA } from '@/lib/theme';
import { CHAVE_PREFS } from '@/lib/prefs';

const CODIGO = `
(function () {
  try {
    var padrao = ${JSON.stringify(APARENCIA_PADRAO)};
    var porTema = ${JSON.stringify(COR_PRINCIPAL_POR_TEMA)};
    var theme = 'escuro', densidade = 'confortavel', cor = padrao.corPrincipal;
    try {
      var bruto = window.localStorage.getItem(${JSON.stringify(CHAVE_APARENCIA)});
      if (bruto) {
        var ap = JSON.parse(bruto);
        if (ap && ap.theme === 'claro') theme = 'claro';
        if (ap && ap.densidade === 'compacta') densidade = 'compacta';
        if (ap && typeof ap.corPrincipal === 'string' && /^#[0-9A-Fa-f]{6}$/.test(ap.corPrincipal)) {
          cor = ap.corPrincipal;
        } else {
          cor = porTema[theme] || cor;
        }
      } else {
        cor = porTema[theme] || cor;
      }
    } catch (e) { /* storage indisponível: segue com o padrão */ }

    var raiz = document.documentElement;
    raiz.setAttribute('data-theme', theme);
    raiz.setAttribute('data-densidade', densidade);
    raiz.style.setProperty('--nx-accent', cor);
    var c = String(cor).toUpperCase();
    raiz.style.setProperty('--nx-accent-rgb', parseInt(c.slice(1, 3), 16) + ' ' + parseInt(c.slice(3, 5), 16) + ' ' + parseInt(c.slice(5, 7), 16));
    if (c !== '#7C3AED' && c !== '#9F8CF5') raiz.setAttribute('data-cor', 'personalizada');
    raiz.style.colorScheme = theme === 'claro' ? 'light' : 'dark';

    // Idioma da interface. Em inglês/espanhol a página fica escondida até o
    // componente Tradutor trocar os textos (evita piscar português); se algo
    // der errado, ela aparece sozinha depois de 4 s.
    var idioma = 'pt-BR';
    try {
      var pr = JSON.parse(window.localStorage.getItem(${JSON.stringify(CHAVE_PREFS)}) || '{}');
      if (pr && (pr.idioma === 'en-US' || pr.idioma === 'es-ES')) idioma = pr.idioma;
    } catch (e) { /* storage indisponível: português */ }
    raiz.setAttribute('lang', idioma);
    if (idioma !== 'pt-BR') {
      raiz.setAttribute('data-traduzindo', '');
      setTimeout(function () { raiz.removeAttribute('data-traduzindo'); }, 4000);
    }
  } catch (e) { /* nunca derruba a renderização por causa do tema */ }
})();
`.trim();

export default function ThemeScript() {
  return <script dangerouslySetInnerHTML={{ __html: CODIGO }} />;
}