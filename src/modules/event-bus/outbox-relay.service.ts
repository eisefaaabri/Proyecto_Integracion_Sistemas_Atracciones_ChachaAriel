import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import { ConfirmChannel } from "amqplib";
import { DataSource } from "typeorm";
import { evento } from "../../common/logging/evento";
import { BookingService } from "../booking/booking.service";
import { aCloudEvent } from "../booking/cloud-event";
import { EXCHANGE_EVENTOS, ROUTING_KEY } from "./event-bus.constants";
import { RabbitMqConexion } from "./rabbitmq.conexion";

const INTERVALO_MS = 2000;
const LOTE = 50;
const CONFIRM_TIMEOUT_MS = 10_000;

// Publica en RabbitMQ lo que el outbox tiene pendiente. Marca el evento como publicado solo
// después del publisher confirm, dentro de la misma transacción que lo bloqueó: si algo
// falla, el rollback lo deja pendiente y sale en el siguiente ciclo (al menos una vez).
@Injectable()
export class OutboxRelayService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(OutboxRelayService.name);
  private canal: ConfirmChannel | null = null;
  private temporizador: NodeJS.Timeout | null = null;
  private ocupado = false;

  constructor(
    private readonly conexion: RabbitMqConexion,
    private readonly bookings: BookingService,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  onApplicationBootstrap() {
    if (!this.conexion.habilitado) return;
    this.conexion.alConectar(async (c) => {
      const canal = await c.createConfirmChannel();
      canal.on("error", (err) =>
        this.logger.warn(
          evento("event_bus.relay.canal_error", { error: err?.message }),
        ),
      );
      canal.on("close", () => {
        if (this.canal === canal) this.canal = null;
      });
      this.canal = canal;
    });
    this.temporizador = setInterval(() => void this.ciclo(), INTERVALO_MS);
    this.temporizador.unref();
    this.conexion.iniciar();
  }

  conexionActual() {
    return {
      enabled: this.conexion.habilitado,
      connected: this.conexion.conectado,
    };
  }

  async estado() {
    let pendientes: number | null = null;
    try {
      pendientes = await this.bookings.contarPendientes();
    } catch {
      pendientes = null;
    }
    return { ...this.conexionActual(), pending_events: pendientes };
  }

  private async ciclo() {
    if (this.ocupado || !this.canal) return;
    this.ocupado = true;
    try {
      while ((await this.publicarLote()) === LOTE);
    } catch (err) {
      this.logger.warn(
        evento("event_bus.relay.lote_fallido", { error: err?.message }),
      );
    } finally {
      this.ocupado = false;
    }
  }

  private publicarLote(): Promise<number> {
    const canal = this.canal;
    if (!canal) return Promise.resolve(0);
    return this.dataSource.transaction(async (m) => {
      const eventos = await this.bookings.tomarPendientes(LOTE, m);
      if (!eventos.length) return 0;
      for (const e of eventos) {
        canal.publish(
          EXCHANGE_EVENTOS,
          ROUTING_KEY[e.evt_tipo] ?? "otro",
          Buffer.from(JSON.stringify(aCloudEvent(e))),
          {
            persistent: true,
            messageId: e.evt_uuid,
            correlationId: e.evt_correlation_id,
            contentType: "application/cloudevents+json",
            type: e.evt_tipo,
            appId: "ecuatravel-atracciones",
            timestamp: Math.floor(e.evt_creado_en.getTime() / 1000),
          },
        );
      }
      await this.esperarConfirms(canal);
      await this.bookings.marcarPublicados(
        eventos.map((e) => e.evt_id),
        m,
      );
      this.logger.log(
        evento("event_bus.relay.publicados", {
          cantidad: eventos.length,
          hasta: eventos[eventos.length - 1].evt_id,
        }),
      );
      return eventos.length;
    });
  }

  private esperarConfirms(canal: ConfirmChannel): Promise<void> {
    let temporizador: NodeJS.Timeout | undefined;
    const limite = new Promise<never>((_, reject) => {
      temporizador = setTimeout(
        () => reject(new Error("RabbitMQ no confirmó la publicación")),
        CONFIRM_TIMEOUT_MS,
      );
    });
    return Promise.race([canal.waitForConfirms(), limite]).finally(() =>
      clearTimeout(temporizador),
    );
  }

  onModuleDestroy() {
    if (this.temporizador) clearInterval(this.temporizador);
  }
}
