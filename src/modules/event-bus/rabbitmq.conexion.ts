import { Injectable, Logger, OnModuleDestroy } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { connect, Connection } from "amqplib";
import { evento } from "../../common/logging/evento";
import { urlRabbitMq } from "../../common/rabbitmq-url";
import {
  busHabilitado,
  COLA_AUDITORIA,
  COLA_AUDITORIA_DLQ,
  EXCHANGE_DLX,
  EXCHANGE_EVENTOS,
} from "./event-bus.constants";

type AlConectar = (conexion: Connection) => Promise<void>;

const TIMEOUT_MS = 5000;
const ESPERA_MAX_MS = 30_000;

// Una sola conexión AMQP para el relay y el consumidor. Si el broker no está o se cae,
// reintenta con backoff exponencial; nunca lanza hacia la app ni tumba el proceso.
@Injectable()
export class RabbitMqConexion implements OnModuleDestroy {
  private readonly logger = new Logger(RabbitMqConexion.name);
  private readonly url: string | undefined;
  readonly habilitado: boolean;
  private conexion: Connection | null = null;
  private readonly suscriptores: AlConectar[] = [];
  private iniciado = false;
  private conectando = false;
  private cerrando = false;
  private intentos = 0;
  private reconexion: NodeJS.Timeout | null = null;

  constructor(config: ConfigService) {
    const url = config.get<string>("RABBITMQ_URL");
    this.url = url ? urlRabbitMq(url) : undefined;
    this.habilitado =
      Boolean(this.url) && busHabilitado(config.get("EVENT_BUS_ENABLED"));
  }

  get conectado(): boolean {
    return this.conexion !== null;
  }

  // Cada suscriptor abre sus canales al conectar y otra vez tras cada reconexión.
  alConectar(fn: AlConectar) {
    this.suscriptores.push(fn);
    if (this.conexion) void this.ejecutar(fn, this.conexion);
  }

  iniciar() {
    if (!this.habilitado || this.iniciado) return;
    this.iniciado = true;
    void this.conectar();
  }

  private async conectar() {
    if (this.cerrando || this.conexion || this.conectando) return;
    this.conectando = true;
    let c: Connection | null = null;
    try {
      c = await connect(this.url!, { timeout: TIMEOUT_MS });
      const actual = c;
      actual.on("error", (err) =>
        this.logger.warn(
          evento("event_bus.conexion.error", { error: err?.message }),
        ),
      );
      actual.on("close", () => {
        if (this.conexion !== actual) return;
        this.conexion = null;
        this.logger.warn(evento("event_bus.conexion.cerrada"));
        this.programarReconexion();
      });
      await this.declararTopologia(actual);
      this.conexion = actual;
      this.intentos = 0;
      this.logger.log(evento("event_bus.conexion.lista"));
      for (const fn of this.suscriptores) await this.ejecutar(fn, actual);
    } catch (err) {
      if (c && this.conexion !== c) await c.close().catch(() => undefined);
      this.logger.warn(
        evento("event_bus.conexion.fallida", {
          error: err?.message || err?.code || String(err),
          intento: this.intentos + 1,
        }),
      );
      this.programarReconexion();
    } finally {
      this.conectando = false;
    }
  }

  private async ejecutar(fn: AlConectar, c: Connection) {
    try {
      await fn(c);
    } catch (err) {
      this.logger.warn(
        evento("event_bus.suscriptor.fallido", { error: err?.message }),
      );
    }
  }

  private programarReconexion() {
    if (this.cerrando || this.reconexion) return;
    const espera = Math.min(ESPERA_MAX_MS, 1000 * 2 ** this.intentos++);
    this.reconexion = setTimeout(() => {
      this.reconexion = null;
      void this.conectar();
    }, espera);
    this.reconexion.unref();
  }

  // Exchange topic durable; la cola de auditoría desvía a la DLQ lo que se rechaza.
  private async declararTopologia(c: Connection) {
    const canal = await c.createChannel();
    try {
      await canal.assertExchange(EXCHANGE_EVENTOS, "topic", { durable: true });
      await canal.assertExchange(EXCHANGE_DLX, "fanout", { durable: true });
      await canal.assertQueue(COLA_AUDITORIA_DLQ, { durable: true });
      await canal.bindQueue(COLA_AUDITORIA_DLQ, EXCHANGE_DLX, "");
      await canal.assertQueue(COLA_AUDITORIA, {
        durable: true,
        deadLetterExchange: EXCHANGE_DLX,
      });
      await canal.bindQueue(COLA_AUDITORIA, EXCHANGE_EVENTOS, "#");
    } finally {
      await canal.close().catch(() => undefined);
    }
  }

  async onModuleDestroy() {
    this.cerrando = true;
    if (this.reconexion) clearTimeout(this.reconexion);
    const c = this.conexion;
    this.conexion = null;
    await c?.close().catch(() => undefined);
  }
}
