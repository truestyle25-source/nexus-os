'use client';

/**
 * Seletor de loja das telas de números (Dashboard, DRE e Indicadores). A lista vem só com as
 * lojas que a pessoa pode consultar; com uma loja só não há o que escolher e ele não aparece.
 */
import { useEffect, useState } from 'react';
import api from '@/lib/api';
import { campo, SeletorFilial, type Filial } from '@/components/fases/base';

export function useLojasDeConsulta(): Filial[] {
  const [lojas, setLojas] = useState<Filial[]>([]);
  useEffect(() => {
    let vivo = true;
    api.get<{ filiais?: Filial[] }>('/filiais', { params: { consulta: 'true' } })
      .then(({ data }) => { if (vivo) setLojas(Array.isArray(data?.filiais) ? data.filiais : []); })
      // Sem acesso à lista de lojas, a tela segue mostrando o total, como antes.
      .catch(() => { if (vivo) setLojas([]); });
    return () => { vivo = false; };
  }, []);
  return lojas;
}

export default function SeletorLoja({ value, onChange, className }: { value: string; onChange: (filialId: string, nome: string) => void; className?: string }) {
  const lojas = useLojasDeConsulta();
  if (lojas.length < 2) return null;
  return <SeletorFilial value={value} onChange={(id) => onChange(id, lojas.find((l) => l.id === id)?.nome ?? '')} filiais={lojas} todas className={className ?? campo} />;
}
