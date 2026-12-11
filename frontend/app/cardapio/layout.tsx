import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Cardápio', robots: { index: false, follow: false } };

export default function LayoutCardapio({ children }: { children: React.ReactNode }) {
  return children;
}
