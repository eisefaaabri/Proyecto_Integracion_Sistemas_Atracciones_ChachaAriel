import { Injectable } from "@nestjs/common";
import { BookingService } from "../booking/booking.service";
import { TipoEventoOutbox } from "../booking/booking.entities";
import { aCloudEvent } from "../booking/cloud-event";

// Feed CloudEvents 1.0 sobre ms_booking.outbox_evento (los eventos se escriben en
// ReservasAppService, dentro de la transacción de cada cambio).
@Injectable()
export class OutboxService {
  constructor(private readonly bookings: BookingService) {}

  async listar(after: number, limit: number, tipo?: TipoEventoOutbox) {
    const eventos = await this.bookings.listarEventos(after, limit, tipo);
    return eventos.map(aCloudEvent);
  }
}
