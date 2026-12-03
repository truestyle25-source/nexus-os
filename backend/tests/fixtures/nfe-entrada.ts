/** XML de NF-e de entrada (fictício) para os testes da importação. */
export function xmlNotaFornecedor(o: { chave: string; cnpjEmit: string; cnpjDest: string; ean: string; doctype?: boolean; rastro?: boolean }) {
  return `<?xml version="1.0" encoding="UTF-8"?>${o.doctype ? '<!DOCTYPE x [<!ENTITY a "b">]>' : ''}
<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00">
 <NFe><infNFe Id="NFe${o.chave}" versao="4.00">
  <ide><cUF>35</cUF><mod>55</mod><serie>1</serie><nNF>4521</nNF><dhEmi>2026-11-28T10:15:00-03:00</dhEmi></ide>
  <emit><CNPJ>${o.cnpjEmit}</CNPJ><xNome>Distribuidora Bom Pre&#231;o LTDA</xNome><xFant>Bom Pre&#231;o</xFant>
   <enderEmit><xLgr>Rua das Flores</xLgr><nro>100</nro><xBairro>Centro</xBairro><cMun>3550308</cMun><xMun>S&#227;o Paulo</xMun><UF>SP</UF><CEP>01001000</CEP><fone>1133334444</fone></enderEmit>
   <IE>123456789110</IE></emit>
  <dest><CNPJ>${o.cnpjDest}</CNPJ><xNome>Mercado</xNome></dest>
  <det nItem="1"><prod><cProd>ARZ-5</cProd><cEAN>${o.ean}</cEAN><xProd>ARROZ TIPO 1 5KG</xProd><NCM>10063021</NCM><CFOP>5102</CFOP><uCom>UN</uCom><qCom>10.0000</qCom><vUnCom>25.0000000000</vUnCom><vProd>250.00</vProd><cEANTrib>${o.ean}</cEANTrib><vDesc>10.00</vDesc>${o.rastro ? '<rastro><nLote>L2026-11</nLote><qLote>6.000</qLote><dFab>2026-10-01</dFab><dVal>2027-01-10</dVal></rastro><rastro><nLote>L2026-12</nLote><qLote>4.000</qLote><dVal>2027-03-01</dVal></rastro>' : ''}</prod></det>
  <det nItem="2"><prod><cProd>OLEO-900</cProd><cEAN>SEM GTIN</cEAN><xProd>OLEO SOJA 900ML CX C/12</xProd><NCM>15079011</NCM><CFOP>5102</CFOP><uCom>CX</uCom><qCom>2.0000</qCom><vUnCom>90.0000000000</vUnCom><vProd>180.00</vProd><cEANTrib>SEM GTIN</cEANTrib></prod></det>
  <total><ICMSTot><vProd>430.00</vProd><vDesc>10.00</vDesc><vFrete>20.00</vFrete><vIPI>5.00</vIPI><vNF>445.00</vNF></ICMSTot></total>
  <cobr><dup><nDup>001</nDup><dVenc>2026-12-28</dVenc><vDup>222.50</vDup></dup><dup><nDup>002</nDup><dVenc>2027-01-27</dVenc><vDup>222.50</vDup></dup></cobr>
 </infNFe><Signature xmlns="http://www.w3.org/2000/09/xmldsig#"><SignedInfo/></Signature></NFe>
 <protNFe versao="4.00"><infProt><chNFe>${o.chave}</chNFe><cStat>100</cStat></infProt></protNFe>
</nfeProc>`;
}
