import { Injectable, Logger, OnApplicationBootstrap } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import { Channel, ConsumeMessage } from "amqplib";
import { DataSource } from "typeorm";
import { evento } from "../../common/logging/evento";
import { TipoEventoOutbox } from "../booking/booking.entities";
import { COLA_AUDITORIA } from "./event-bus.constants";
import { RabbitMqConexion } from "./rabbitmq.conexion";

const PREFETCH = 10;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TIPOS = new Set<string>(Object.values(TipoEventoOutbox));

class MensajeInvalido extends Error {}

interface CloudEventRecibido {
  event_id: string;
  event_type: string;
  aggregate_id: string;
  correlation_id?: string;
}

function leer(msg: ConsumeMessage): CloudEventRecibido {
  let cuerpo: Partial<CloudEventRecibido>;
  try {
    cuerpo = JSON.parse(msg.content.toString("utf8"));
  } catch {
    throw new MensajeInvalido("JSON inválido");
  }
  if (
    !cuerpo ||
    typeof cuerpo.event_id !== "string" ||
    !UUID.test(cuerpo.event_id) ||
    !TIPOS.has(cuerpo.event_type ?? "") ||
    typeof cuerpo.aggregate_id !== "string"
  )
    throw new MensajeInvalido("No es un CloudEvent de Ecuatravel");
  return cuerpo as CloudEventRecibido;
}

// Consumidor del bus: guarda cada evento en ms_audit.bitacora una sola vez (el índice único
// por event_id absorbe las entregas repetidas). Un mensaje inválido va directo a la DLQ;
// un error de base se reintenta una vez y, si vuelve a fallar, también va a la DLQ.
@Injectable()
export class AuditoriaConsumer implements OnApplicationBootstrap {
  private readonly logger = new Logger(AuditoriaConsumer.name);

  constructor(
    private readonly conexion: RabbitMqConexion,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  onApplicationBootstrap() {
    if (!this.conexion.habilitado) return;
    this.conexion.alConectar(async (c) => {
      const canal = await c.createChannel();
      canal.on("error", (err) =>
        this.logger.warn(
          evento("event_bus.auditoria.canal_error", { error: err?.message }),
        ),
      );
      await canal.prefetch(PREFETCH);
      await canal.consume(COLA_AUDITORIA, (msg) => {
        if (msg) void this.procesar(canal, msg);
      });
    });
    this.conexion.iniciar();
  }

  private async procesar(canal: Channel, msg: ConsumeMessage) {
    try {
      const e = leer(msg);
      await this.dataSource.query(
        `INSERT INTO ms_audit.bitacora (bit_accion, bit_entidad, bit_entidad_id, bit_detalle)
         VALUES ($1, $2, $3, $4::jsonb)
         ON CONFLICT ((bit_detalle->>'event_id')) WHERE bit_accion LIKE 'evento.%' DO NOTHING`,
        [
          `evento.${e.event_type}`,
          e.event_type === TipoEventoOutbox.STOCK_ACTUALIZADO
            ? "atraccion"
            : "reserva",
          e.aggregate_id.slice(0, 64),
          msg.content.toString("utf8"),
        ],
      );
      canal.ack(msg);
    } catch (err) {
      const invalido = err instanceof MensajeInvalido;
      const reintentar = !invalido && !msg.fields.redelivered;
      this.logger.warn(
        evento("event_bus.auditoria.rechazado", {
          motivo: err?.message,
          message_id: msg.properties.messageId ?? null,
          destino: reintentar ? "reintento" : "dlq",
        }),
      );
      try {
        canal.nack(msg, false, reintentar);
      } catch {
        // Canal cerrado: RabbitMQ reentrega el mensaje al reconectar.
      }
    }
  }
}
