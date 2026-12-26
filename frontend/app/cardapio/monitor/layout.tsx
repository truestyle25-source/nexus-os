import type { Metadata, Viewport } from 'next';

export const metadata: Metadata = { title: 'Monitor da mesa', robots: { index: false, follow: false } };
// Tela fixa na mesa: sem zoom de pinça para o cliente não "perder" o cardápio.
export const viewport: Viewport = { width: 'device-width', initialScale: 1, maximumScale: 1, userScalable: false };

export default function LayoutMonitor({ children }: { children: React.ReactNode }) {
  return children;
}
