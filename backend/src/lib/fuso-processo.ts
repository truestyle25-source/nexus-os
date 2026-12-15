/**
 * Fuso do processo do servidor.
 *
 * Boa parte do código calcula "hoje", "início do mês" e "dia da venda" com a
 * hora LOCAL do servidor (setHours(0), new Date(ano, mês, 1)…), escrito pensando
 * no horário de Brasília. No Render o servidor roda em UTC: entre 21h e meia-noite
 * uma venda caía no dia seguinte, o gráfico mostrava data futura e "Vendas hoje"
 * mudava de dia às 21h. Fixar o fuso aqui faz essas contas baterem com a loja.
 *
 * Este arquivo é o PRIMEIRO import do server.ts. Se TZ já vier definido no
 * ambiente, ele é respeitado.
 */
if (!process.env.TZ) process.env.TZ = process.env.EMPRESA_FUSO || 'America/Sao_Paulo';
export {};
