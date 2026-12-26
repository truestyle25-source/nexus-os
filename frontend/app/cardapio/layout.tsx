import type { Metadata } from 'next';
import localFont from 'next/font/local';

const titulo = localFont({ src: './fontes/bricolage-grotesque.woff2', weight: '500 800', variable: '--mon-titulo', display: 'swap' });
const texto = localFont({ src: './fontes/figtree.woff2', weight: '400 700', variable: '--mon-texto', display: 'swap' });

export const metadata: Metadata = { title: 'Cardápio', robots: { index: false, follow: false } };

export default function LayoutCardapio({ children }: { children: React.ReactNode }) {
  return <div className={`${titulo.variable} ${texto.variable}`}>{children}</div>;
}
