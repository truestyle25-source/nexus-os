import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Acompanhe seu pedido', robots: { index: false, follow: false } };

export default function LayoutAcompanhar({ children }: { children: React.ReactNode }) {
  return children;
}
