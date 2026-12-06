import { TipoEventoOutbox } from "../booking/booking.entities";

export const EXCHANGE_EVENTOS = "ecuatravel.eventos";
export const EXCHANGE_DLX = "ecuatravel.eventos.dlx";
export const COLA_AUDITORIA = "ecuatravel.auditoria";
export const COLA_AUDITORIA_DLQ = "ecuatravel.auditoria.dlq";

export const ROUTING_KEY: Record<TipoEventoOutbox, string> = {
  [TipoEventoOutbox.RESERVA_CREADA]: "reserva.creada",
  [TipoEventoOutbox.RESERVA_CONFIRMADA]: "reserva.confirmada",
  [TipoEventoOutbox.RESERVA_CANCELADA]: "reserva.cancelada",
  [TipoEventoOutbox.STOCK_ACTUALIZADO]: "stock.actualizado",
};

export function busHabilitado(valor: string | undefined): boolean {
  return ["true", "1", "on"].includes((valor ?? "").trim().toLowerCase());
}
