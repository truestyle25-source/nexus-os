// Controle da simulação: pausar/continuar/encerrar com segurança.
// "Encerrar" só para ENTRE operações: a chamada em andamento termina e nada fica pela metade.
export class Encerrado extends Error { constructor() { super('Simulação encerrada pelo operador.'); } }
export const controle = {
  estado: 'PARADA', // PARADA | RODANDO | PAUSADA | ENCERRANDO | CONCLUIDA | FALHOU
  pedidoParar: false,
  _esperas: [],
  emAndamento: 0,
  pausar() { if (this.estado === 'RODANDO') this.estado = 'PAUSADA'; },
  continuar() { if (this.estado === 'PAUSADA') { this.estado = 'RODANDO'; this._esperas.splice(0).forEach((f) => f()); } },
  encerrar() { if (['RODANDO', 'PAUSADA'].includes(this.estado)) { this.pedidoParar = true; this.estado = 'ENCERRANDO'; this._esperas.splice(0).forEach((f) => f()); } },
  async ponto() {
    if (this.pedidoParar) throw new Encerrado();
    while (this.estado === 'PAUSADA') await new Promise((r) => this._esperas.push(r));
    if (this.pedidoParar) throw new Encerrado();
  },
};
