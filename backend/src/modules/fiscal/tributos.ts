/**
 * Fase 2 (11/12/2026) — cálculo dos impostos de cada item da nota, a partir do cadastro fiscal do
 * produto (Produtos › Fiscal). Nenhuma regra é presumida: quando o CST pede um valor que o cadastro
 * não tem (alíquota, ST), o item vai para "Faltam dados" em vez de sair com imposto inventado.
 *
 *  - ICMS (regime normal): CST 00 e 20 calculados (base = valor líquido + frete; 20 com redução).
 *    CST 40/41/50/51/60 sem destaque. CST com ST (10/30/70) e 90 com ST não são calculados aqui.
 *  - ICMS (Simples): CSOSN 101 informa o crédito (alíquota do cadastro); 102/103/300/400/500 sem destaque;
 *    900 com destaque só se o cadastro tiver alíquota.
 *  - PIS/COFINS: CST 01 e 02 (alíquota do cadastro) calculados; os demais sem destaque.
 *  - IBS/CBS (reforma, LC 214/2025): só quando ligado na Central (Focus › avançadas). Alíquota do
 *    produto prevalece; sem ela, usa a tabela de vigência abaixo. Sem CST/cClassTrib → "Faltam dados".
 */

const arred2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;

export interface CadastroFiscal {
  origemMercadoria?: number | null; cstIcms?: string | null; csosn?: string | null;
  aliquotaIcms?: unknown; reducaoBaseIcms?: unknown;
  cstPis?: string | null; aliquotaPis?: unknown; cstCofins?: string | null; aliquotaCofins?: unknown;
  cstIbsCbs?: string | null; classificacaoTributaria?: string | null; aliquotaIbs?: unknown; aliquotaCbs?: unknown;
}

/**
 * Vigência das alíquotas de teste/transição do IBS e da CBS (LC 214/2025, arts. 343–346).
 * 2026: ano de teste (CBS 0,9% e IBS 0,1% — compensáveis com PIS/COFINS). 2027–2028: IBS 0,05% UF +
 * 0,05% município; a CBS cheia depende da alíquota de referência a ser fixada pelo Senado → o produto
 * precisa ter a alíquota no cadastro. Depois de 2028: só pelo cadastro.
 */
export const VIGENCIAS_IBS_CBS: Array<{ de: string; ate: string; cbs: number | null; ibsUf: number; ibsMun: number; observacao: string }> = [
  { de: '2026-01-01', ate: '2026-12-31', cbs: 0.9, ibsUf: 0.1, ibsMun: 0, observacao: 'Ano de teste: valores informativos, compensados com PIS/COFINS.' },
  { de: '2027-01-01', ate: '2028-12-31', cbs: null, ibsUf: 0.05, ibsMun: 0.05, observacao: 'CBS cheia (alíquota de referência a definir); IBS 0,1% repartido UF/município.' },
];

export function vigenciaIbsCbs(data: Date) {
  const d = data.toISOString().slice(0, 10);
  return VIGENCIAS_IBS_CBS.find((v) => d >= v.de && d <= v.ate) ?? null;
}

const num = (v: unknown): number | null => (v === null || v === undefined || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null);

export interface ImpostosItem {
  campos: Record<string, unknown>;
  faltando: string[];
  /** Resumo para relatórios e SPED. */
  resumo: { baseIcms: number; aliquotaIcms: number; icms: number; reducaoBase: number; basePis: number; pis: number; baseCofins: number; cofins: number; baseIbsCbs: number; cbs: number; ibsUf: number; ibsMun: number };
}

/**
 * Impostos de um item. `valorLiquido` = bruto − desconto; `frete` entra na base do ICMS.
 * `ibsCbs` = { ligado, cstPadrao, classTribPadrao } da Central.
 */
export function impostosDoItem(p: {
  nome: string; simples: boolean; fiscal: CadastroFiscal | null | undefined; valorLiquido: number; frete?: number; data?: Date;
  ibsCbs?: { ligado: boolean; cstPadrao?: string | null; classTribPadrao?: string | null };
}): ImpostosItem {
  const f = p.fiscal ?? {};
  const faltando: string[] = [];
  const campos: Record<string, unknown> = {};
  const resumo = { baseIcms: 0, aliquotaIcms: 0, icms: 0, reducaoBase: 0, basePis: 0, pis: 0, baseCofins: 0, cofins: 0, baseIbsCbs: 0, cbs: 0, ibsUf: 0, ibsMun: 0 };
  const base = arred2(p.valorLiquido + (p.frete ?? 0));
  const aliqIcms = num(f.aliquotaIcms);

  if (p.simples) {
    const csosn = String(f.csosn ?? '');
    if (csosn === '101') {
      if (aliqIcms === null) faltando.push(`alíquota de crédito do ICMS (CSOSN 101) de "${p.nome}"`);
      else Object.assign(campos, { icms_aliquota_credito_simples: aliqIcms, icms_valor_credito_simples: arred2((base * aliqIcms) / 100) });
    } else if (csosn === '900' && aliqIcms !== null && aliqIcms > 0) {
      const icms = arred2((base * aliqIcms) / 100);
      Object.assign(campos, { icms_modalidade_base_calculo: 3, icms_base_calculo: base, icms_aliquota: aliqIcms, icms_valor: icms });
      Object.assign(resumo, { baseIcms: base, aliquotaIcms: aliqIcms, icms });
    } else if (['201', '202', '203'].includes(csosn)) {
      faltando.push(`ICMS ST de "${p.nome}" (CSOSN ${csosn}: o NEXUS não calcula substituição tributária; use 500 se o ICMS já foi retido)`);
    }
  } else {
    const cst = String(f.cstIcms ?? '');
    if (cst === '00' || cst === '20') {
      if (aliqIcms === null) faltando.push(`alíquota do ICMS de "${p.nome}" (CST ${cst})`);
      else {
        const red = cst === '20' ? num(f.reducaoBaseIcms) : 0;
        if (cst === '20' && (red === null || red <= 0)) faltando.push(`redução da base do ICMS de "${p.nome}" (CST 20)`);
        else {
          const baseRed = arred2(base * (1 - (red ?? 0) / 100));
          const icms = arred2((baseRed * aliqIcms) / 100);
          Object.assign(campos, { icms_modalidade_base_calculo: 3, icms_base_calculo: baseRed, icms_aliquota: aliqIcms, icms_valor: icms, ...(cst === '20' ? { icms_reducao_base_calculo: red } : {}) });
          Object.assign(resumo, { baseIcms: baseRed, aliquotaIcms: aliqIcms, icms, reducaoBase: arred2(base - baseRed) });
        }
      }
    } else if (['10', '30', '70'].includes(cst)) {
      faltando.push(`ICMS ST de "${p.nome}" (CST ${cst}: o NEXUS não calcula substituição tributária; confirme o CST com o contador)`);
    } else if (cst === '90' && aliqIcms !== null && aliqIcms > 0) {
      const icms = arred2((base * aliqIcms) / 100);
      Object.assign(campos, { icms_modalidade_base_calculo: 3, icms_base_calculo: base, icms_aliquota: aliqIcms, icms_valor: icms });
      Object.assign(resumo, { baseIcms: base, aliquotaIcms: aliqIcms, icms });
    }
  }

  for (const [tributo, cst, aliq] of [['pis', f.cstPis, f.aliquotaPis], ['cofins', f.cstCofins, f.aliquotaCofins]] as const) {
    if (cst !== '01' && cst !== '02') continue;
    const a = num(aliq);
    // Simples: PIS/COFINS vão no DAS; sem alíquota no cadastro a nota sai como sempre saiu (sem destaque).
    if (a === null) { if (!p.simples) faltando.push(`alíquota do ${tributo.toUpperCase()} de "${p.nome}" (CST ${cst})`); continue; }
    const valor = arred2((p.valorLiquido * a) / 100);
    Object.assign(campos, { [`${tributo}_base_calculo`]: arred2(p.valorLiquido), [`${tributo}_aliquota_porcentual`]: a, [`${tributo}_valor`]: valor });
    if (tributo === 'pis') Object.assign(resumo, { basePis: arred2(p.valorLiquido), pis: valor });
    else Object.assign(resumo, { baseCofins: arred2(p.valorLiquido), cofins: valor });
  }

  if (p.ibsCbs?.ligado) {
    const cst = String(f.cstIbsCbs || p.ibsCbs.cstPadrao || '');
    const cClass = String(f.classificacaoTributaria || p.ibsCbs.classTribPadrao || '');
    if (!/^\d{3}$/.test(cst)) faltando.push(`CST do IBS/CBS de "${p.nome}"`);
    if (!/^\d{6}$/.test(cClass)) faltando.push(`classificação tributária (cClassTrib) do IBS/CBS de "${p.nome}"`);
    const vig = vigenciaIbsCbs(p.data ?? new Date());
    const cbsA = num(f.aliquotaCbs) ?? vig?.cbs ?? null;
    const ibsTotal = num(f.aliquotaIbs);
    const ibsUfA = ibsTotal !== null ? ibsTotal : vig?.ibsUf ?? null;
    const ibsMunA = ibsTotal !== null ? 0 : vig?.ibsMun ?? null;
    if (cbsA === null) faltando.push(`alíquota da CBS de "${p.nome}" (sem alíquota de referência para a data)`);
    if (ibsUfA === null || ibsMunA === null) faltando.push(`alíquota do IBS de "${p.nome}"`);
    if (!faltando.some((x) => x.includes('IBS') || x.includes('CBS'))) {
      const b = arred2(p.valorLiquido);
      const cbs = arred2((b * cbsA!) / 100);
      const ibsUf = arred2((b * ibsUfA!) / 100);
      const ibsMun = arred2((b * ibsMunA!) / 100);
      Object.assign(campos, {
        ibs_cbs_situacao_tributaria: cst, ibs_cbs_classificacao_tributaria: cClass, ibs_cbs_base_calculo: b,
        cbs_aliquota: cbsA, cbs_valor: cbs, ibs_uf_aliquota: ibsUfA, ibs_uf_valor: ibsUf, ibs_mun_aliquota: ibsMunA, ibs_mun_valor: ibsMun,
        ibs_valor_total: arred2(ibsUf + ibsMun),
      });
      Object.assign(resumo, { baseIbsCbs: b, cbs, ibsUf, ibsMun });
    }
  }
  return { campos, faltando, resumo };
}

/** Totais da nota para IBS/CBS (grupo de totais da reforma). */
export function totaisIbsCbs(items: Array<Record<string, unknown>>): Record<string, number> | null {
  if (!items.some((i) => i.ibs_cbs_base_calculo !== undefined)) return null;
  const s = (k: string) => arred2(items.reduce((t, i) => t + Number(i[k] ?? 0), 0));
  return {
    ibs_cbs_base_calculo: s('ibs_cbs_base_calculo'), cbs_valor_total: s('cbs_valor'),
    ibs_uf_valor_total: s('ibs_uf_valor'), ibs_mun_valor_total: s('ibs_mun_valor'), ibs_valor_total: s('ibs_valor_total'),
  };
}

/** Resumo de um item já enviado (dadosNota) — base do SPED e da apuração. */
export function resumoDoItemEnviado(i: Record<string, any>) {
  const n = (k: string) => Number(i[k] ?? 0) || 0;
  const liquido = arred2(n('valor_bruto') - n('valor_desconto'));
  return {
    codigo: String(i.codigo_produto ?? ''), descricao: String(i.descricao ?? ''), ncm: String(i.codigo_ncm ?? ''), cfop: String(i.cfop ?? ''),
    unidade: String(i.unidade_comercial ?? 'UN'), quantidade: n('quantidade_comercial'), bruto: n('valor_bruto'), desconto: n('valor_desconto'),
    frete: n('valor_frete'), outras: n('valor_outras_despesas'), liquido, operacao: arred2(liquido + n('valor_frete') + n('valor_outras_despesas')),
    origem: n('icms_origem'), cstIcms: String(i.icms_situacao_tributaria ?? ''), baseIcms: n('icms_base_calculo'), aliquotaIcms: n('icms_aliquota'), icms: n('icms_valor'),
    reducao: i.icms_reducao_base_calculo ? arred2(liquido + n('valor_frete') - n('icms_base_calculo')) : 0,
    cstPis: String(i.pis_situacao_tributaria ?? ''), basePis: n('pis_base_calculo'), aliquotaPis: n('pis_aliquota_porcentual'), pis: n('pis_valor'),
    cstCofins: String(i.cofins_situacao_tributaria ?? ''), baseCofins: n('cofins_base_calculo'), aliquotaCofins: n('cofins_aliquota_porcentual'), cofins: n('cofins_valor'),
    cstIbsCbs: String(i.ibs_cbs_situacao_tributaria ?? ''), classTrib: String(i.ibs_cbs_classificacao_tributaria ?? ''), baseIbsCbs: n('ibs_cbs_base_calculo'),
    cbs: n('cbs_valor'), ibsUf: n('ibs_uf_valor'), ibsMun: n('ibs_mun_valor'),
  };
}
