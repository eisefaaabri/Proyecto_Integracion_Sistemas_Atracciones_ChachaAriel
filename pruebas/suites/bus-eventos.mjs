// Bus de eventos (semanas 6 y 15): outbox → RabbitMQ local → consumidor de auditoría.
// Solo corre si hay un RabbitMQ local; el backend aislado arranca con EVENT_BUS_ENABLED=true.
import crypto from "node:crypto";
import path from "node:path";
import { createRequire } from "node:module";
import { caso, clase, idem, fechaEc, slotId } from "../lib/arnes.mjs";
import { CLAVE_BOOKING, ROOT, consultar } from "../lib/entorno.mjs";

const N = "INTEGRACION";
const require = createRequire(path.join(ROOT, "package.json"));
const amqp = require("amqplib");
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

async function hasta(fn, ms = 15_000) {
  const fin = Date.now() + ms;
  for (;;) {
    const valor = await fn();
    if (valor || Date.now() > fin) return valor;
    await esperar(500);
  }
}

export async function busEventos(ctx) {
  console.log("\n▶ Bus de eventos (RabbitMQ local)");
  const { http, dbUrl } = ctx;
  const filasDe = (eventId) =>
    consultar(dbUrl, `SELECT bit_id, bit_detalle FROM ms_audit.bitacora WHERE bit_detalle->>'event_id' = $1`, [eventId]);

  await caso({ nivel: N, id: "B01", nombre: "El health informa el bus de eventos encendido y conectado", esperado: "ACEPTADA" }, async () => {
    let res;
    await hasta(async () => (res = await http("GET", "/v3/health")).body.event_bus?.connected);
    const bus = res.body.event_bus ?? {};
    return { observado: clase(res.status), checks: [[bus.enabled === true, "enabled no es true"], [bus.connected === true, "no conectó a RabbitMQ"]] };
  });

  let reserva;
  let cid;
  await caso({ nivel: N, id: "B02", nombre: "Una reserva llega a la bitácora por RabbitMQ con su mismo correlation_id", esperado: "ACEPTADA" }, async () => {
    const t = { fecha: fechaEc(5), hora: ctx.horas?.[0] ?? "09:00" };
    cid = `bus-${crypto.randomUUID()}`;
    const res = await http("POST", "/v3/reservas", {
      apiKey: CLAVE_BOOKING,
      headers: idem(),
      correlationId: cid,
      body: {
        attraction_id: ctx.atraccion.id, slot_id: slotId(t.fecha, t.hora), date: t.fecha, adult_count: 1,
        payment_method: { method: "CREDIT_CARD" }, client_id: ctx.cliente?.client_id,
        booking_reservation_id: `RES-BUS-${Date.now()}`,
        customer: { full_name: "Bus Pruebas", email: "bus.pruebas@ejemplo.test", document_id: "1712345678" },
      },
    });
    reserva = res.body;
    const filas = await hasta(async () => {
      const f = await consultar(dbUrl, `SELECT bit_accion, bit_detalle FROM ms_audit.bitacora WHERE bit_entidad_id = $1`, [reserva?.reservation_code ?? "-"]);
      return f.length ? f : null;
    });
    const pendientes = await consultar(dbUrl, `SELECT count(*)::int AS n FROM ms_booking.outbox_evento WHERE evt_correlation_id = $1 AND evt_publicado_en IS NULL`, [cid]);
    return {
      observado: clase(res.status),
      checks: [
        [filas?.length === 1, `filas en bitácora: ${filas?.length ?? 0}`],
        [/^evento\.RESERVA_/.test(filas?.[0]?.bit_accion ?? ""), `acción ${filas?.[0]?.bit_accion}`],
        [filas?.[0]?.bit_detalle?.correlation_id === cid, "el correlation_id no viajó por el bus"],
        [pendientes[0].n === 0, `${pendientes[0].n} eventos siguen pendientes en el outbox`],
      ],
    };
  });

  await caso({ nivel: N, id: "B03", nombre: "Republicar el mismo evento no duplica la bitácora (idempotencia)", esperado: "ACEPTADA" }, async () => {
    const [fila] = await consultar(dbUrl, `SELECT bit_detalle FROM ms_audit.bitacora WHERE bit_entidad_id = $1`, [reserva?.reservation_code ?? "-"]);
    const ev = fila?.bit_detalle;
    if (!ev) return { observado: "ERROR", mensaje: "B02 no dejó evento para republicar" };
    const conexion = await amqp.connect(ctx.rabbitmqUrl);
    try {
      const canal = await conexion.createConfirmChannel();
      canal.publish("ecuatravel.eventos", "reserva.repetida", Buffer.from(JSON.stringify(ev)), { persistent: true, messageId: ev.event_id });
      await canal.waitForConfirms();
    } finally {
      await conexion.close();
    }
    await esperar(2500);
    const filas = await filasDe(ev.event_id);
    return { observado: "ACEPTADA", checks: [[filas.length === 1, `filas para el event_id: ${filas.length}`]] };
  });

  await caso({ nivel: N, id: "B04", nombre: "Un mensaje que no es un CloudEvent válido termina en la DLQ", esperado: "ACEPTADA" }, async () => {
    const id = `basura-${crypto.randomUUID()}`;
    const conexion = await amqp.connect(ctx.rabbitmqUrl);
    try {
      const canal = await conexion.createConfirmChannel();
      canal.publish("ecuatravel.eventos", "reserva.basura", Buffer.from("{no es json"), { messageId: id });
      await canal.waitForConfirms();
      const enDlq = await hasta(async () => {
        const msg = await canal.get("ecuatravel.auditoria.dlq", { noAck: false });
        if (!msg) return null;
        canal.ack(msg);
        return msg.properties.messageId === id ? msg : null;
      }, 10_000);
      return { observado: "ACEPTADA", checks: [[Boolean(enDlq), "el mensaje no llegó a ecuatravel.auditoria.dlq"]] };
    } finally {
      await conexion.close();
    }
  });

  await caso({ nivel: N, id: "B05", nombre: "El administrador consulta los eventos consumidos con su correlation_id", esperado: "ACEPTADA" }, async () => {
    const res = await http("GET", "/v2/admin/auditoria/eventos?limit=20", { token: ctx.tokenAdmin });
    const ev = res.body.data?.find((e) => e.aggregate_id === reserva?.reservation_code);
    return { observado: clase(res.status), checks: [[ev?.correlation_id === cid, "no aparece la reserva con su correlation_id"], [res.body.bus?.pending_events === 0, `pendientes: ${res.body.bus?.pending_events}`]] };
  });

  await caso({ nivel: N, id: "B06", nombre: "El guía (OPERADOR) no puede ver la auditoría", esperado: "RECHAZADA" }, async () => {
    const res = await http("GET", "/v2/admin/auditoria/eventos", { token: ctx.tokenGuia });
    return { observado: clase(res.status), checks: [[res.status === 403, `HTTP ${res.status}`]] };
  });

  await caso({ nivel: N, id: "B07", nombre: "La auditoría exige sesión", esperado: "RECHAZADA" }, async () => {
    const res = await http("GET", "/v2/admin/auditoria/eventos");
    return { observado: clase(res.status), checks: [[res.status === 401, `HTTP ${res.status}`]] };
  });
}
