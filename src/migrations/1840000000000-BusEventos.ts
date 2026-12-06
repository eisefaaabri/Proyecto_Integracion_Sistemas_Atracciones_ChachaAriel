import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Bus de eventos interno: el relay publica en RabbitMQ los eventos del outbox que aún no
 * tienen fecha de publicación y el consumidor de auditoría los guarda una sola vez.
 * Los eventos anteriores se dan por publicados para no reenviar el histórico.
 */
export class BusEventos1840000000000 implements MigrationInterface {
  name = "BusEventos1840000000000";

  public async up(q: QueryRunner): Promise<void> {
    await q.query(
      `ALTER TABLE ms_booking.outbox_evento ADD COLUMN IF NOT EXISTS evt_publicado_en TIMESTAMPTZ NULL`,
    );
    await q.query(
      `UPDATE ms_booking.outbox_evento SET evt_publicado_en = evt_creado_en WHERE evt_publicado_en IS NULL`,
    );
    await q.query(
      `CREATE INDEX IF NOT EXISTS ix_outbox_evento_pendiente ON ms_booking.outbox_evento (evt_id) WHERE evt_publicado_en IS NULL`,
    );
    await q.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS ux_bitacora_event_id ON ms_audit.bitacora ((bit_detalle->>'event_id')) WHERE bit_accion LIKE 'evento.%'`,
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX IF EXISTS ms_audit.ux_bitacora_event_id`);
    await q.query(`DROP INDEX IF EXISTS ms_booking.ix_outbox_evento_pendiente`);
    await q.query(
      `ALTER TABLE ms_booking.outbox_evento DROP COLUMN IF EXISTS evt_publicado_en`,
    );
  }
}
