import type { Metadata, Viewport } from 'next';
import localFont from 'next/font/local';

const titulo = localFont({ src: './fontes/bricolage-grotesque.woff2', weight: '500 800', variable: '--mon-titulo', display: 'swap' });
const texto = localFont({ src: './fontes/figtree.woff2', weight: '400 700', variable: '--mon-texto', display: 'swap' });

export const metadata: Metadata = { title: 'Monitor da mesa', robots: { index: false, follow: false } };
// Tela fixa na mesa: sem zoom de pinça para o cliente não "perder" o cardápio.
export const viewport: Viewport = { width: 'device-width', initialScale: 1, maximumScale: 1, userScalable: false };

export default function LayoutMonitor({ children }: { children: React.ReactNode }) {
  return <div className={`${titulo.variable} ${texto.variable}`}>{children}</div>;
}
