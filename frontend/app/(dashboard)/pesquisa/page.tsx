import { redirect } from 'next/navigation';

// 15/12/2026: a tela "Pesquisa global" foi retirada a pedido do Samuel.
// A busca rápida do topo ("Buscar no NEXUS") continua. Quem tinha o endereço
// antigo salvo cai no Dashboard em vez de ver uma página de erro.
export default function PesquisaRetirada() {
  redirect('/');
}
