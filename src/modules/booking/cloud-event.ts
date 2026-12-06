import { OutboxEvento } from "./booking.entities";

export const CLOUD_EVENT_SOURCE = "/api/v3/atracciones";

// Formato CloudEvents 1.0 compartido por el feed GET /eventos y el bus de eventos.
export function aCloudEvent(e: OutboxEvento) {
  return {
    specversion: "1.0",
    source: CLOUD_EVENT_SOURCE,
    event_id: e.evt_uuid,
    sequence_number: e.evt_id,
    event_type: e.evt_tipo,
    aggregate_id: e.evt_agregado_id,
    correlation_id: e.evt_correlation_id,
    timestamp: e.evt_creado_en.toISOString(),
    payload: e.evt_payload,
    data: e.evt_payload,
  };
}
