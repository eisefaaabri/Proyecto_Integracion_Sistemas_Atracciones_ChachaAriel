import { Module } from "@nestjs/common";
import { BookingModule } from "../booking/booking.module";
import { RolesGuard } from "../auth/roles.guard";
import { AuditoriaConsumer } from "./auditoria.consumer";
import { AuditoriaController } from "./auditoria.controller";
import { OutboxRelayService } from "./outbox-relay.service";
import { RabbitMqConexion } from "./rabbitmq.conexion";

// Bus de eventos interno (RabbitMQ): outbox → exchange "ecuatravel.eventos" → auditoría.
// Se activa con EVENT_BUS_ENABLED=true y RABBITMQ_URL; sin ellos no abre conexiones.
@Module({
  imports: [BookingModule],
  controllers: [AuditoriaController],
  providers: [
    RabbitMqConexion,
    OutboxRelayService,
    AuditoriaConsumer,
    RolesGuard,
  ],
  exports: [OutboxRelayService],
})
export class EventBusModule {}
