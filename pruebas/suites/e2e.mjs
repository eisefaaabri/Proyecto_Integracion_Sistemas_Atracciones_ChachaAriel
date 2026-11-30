// Pruebas E2E (cima de la pirámide): flujos completos por HTTP como los recorren
// Booking (API v3) y un turista en la web (API v2), de punta a punta.
import { caso, clase, idem, fechaEc, slotId, turnoDentroDe24h } from "../lib/arnes.mjs";
import { CLAVE_BOOKING } from "../lib/entorno.mjs";

const N = "E2E";
const r = (res, checks = []) => ({ observado: clase(res.status), checks, mensaje: res.status >= 400 ? JSON.stringify(res.body).slice(0, 200) : null });

export async function e2e(ctx) {
  console.log("\n▶ Pruebas E2E");
  const { http } = ctx;
  const K = { apiKey: CLAVE_BOOKING };
  const atr = ctx.atraccion.id;
  const DOC = "1712345678";
  const fecha = fechaEc(3);
  const reservarBooking = (t, n, extra = {}) =>
    http("POST", "/v3/reservas", {
      ...K,
      headers: extra.headers ?? idem(),
      body: {
        attraction_id: atr, slot_id: slotId(t.fecha, t.hora), date: t.fecha, adult_count: n, payment_method: { method: "CREDIT_CARD" },
        client_id: ctx.cliente?.client_id, booking_reservation_id: `RES-E2E-${Date.now()}`,
        customer: { full_name: "Pepito Pruebas", email: "pepito.pruebas@ejemplo.test", document_id: DOC },
      },
    });
  const libres = async (t) => {
    const res = await http("GET", `/v3/atracciones/${atr}/disponibilidad?date=${t.fecha}`, K);
    return res.body.time_slots?.find((s) => s.slot_id === slotId(t.fecha, t.hora))?.available_slots;
  };

  // ===== Flujo 1: compra desde Booking, stock en vivo y check-in presencial
  const t9 = { fecha, hora: "09:00" };
  let reserva;
  const clave = idem();
  await caso({ nivel: N, id: "E01", nombre: "Booking compra 3 cupos para un turista registrado", esperado: "ACEPTADA" }, async () => {
    const res = await reservarBooking(t9, 3, { headers: clave });
    reserva = res.body;
    return r(res, [[res.body.status === "CONFIRMED", `estado ${res.body.status}`]]);
  });
  await caso({ nivel: N, id: "E02", nombre: "El stock baja a 7 en la API y en el panel Stock en vivo", esperado: "ACEPTADA" }, async () => {
    const api = await libres(t9);
    const res = await http("GET", `/v2/admin/stock?fecha=${fecha}`, { token: ctx.tokenGuia });
    const turno = res.body.data?.find((a) => a.atraccion_id === atr)?.turnos.find((x) => x.hora === "09:00");
    return r(res, [[api === 7 && turno?.disponible === 7, `API ${api}, panel ${turno?.disponible}`]]);
  });
  await caso({ nivel: N, id: "E03", nombre: "Reintento con la misma Idempotency-Key no duplica la reserva", esperado: "ACEPTADA" }, async () => {
    const res = await reservarBooking(t9, 3, { headers: clave });
    return r(res, [[res.body.reservation_id === reserva?.reservation_id, "devolvió otra reserva"], [(await libres(t9)) === 7, "volvió a descontar cupos"]]);
  });
  await caso({ nivel: N, id: "E04", nombre: "El guía encuentra la reserva por código como PENDIENTE_ASISTENCIA", esperado: "ACEPTADA" }, async () => {
    const res = await http("GET", `/v2/admin/reservas?q=${reserva?.reservation_code}`, { token: ctx.tokenGuia });
    const fila = res.body.data?.[0];
    return r(res, [[fila?.estado_asistencia === "PENDIENTE_ASISTENCIA" && fila?.canal === "BOOKING", JSON.stringify(fila)?.slice(0, 160)]]);
  });
  await caso({ nivel: N, id: "E05", nombre: "Check-in con un documento que no es del titular → 403", esperado: "RECHAZADA" }, async () =>
    r(await http("POST", `/v2/admin/reservas/${reserva?.reservation_id}/checkin`, { token: ctx.tokenGuia, body: { documento_identidad: "0999999999" } })));
  await caso({ nivel: N, id: "E06", nombre: "Llegan 5 personas para 3 boletos → se pide otra compra (422)", esperado: "RECHAZADA" }, async () => {
    const res = await http("POST", `/v2/admin/reservas/${reserva?.reservation_id}/checkin`, { token: ctx.tokenGuia, body: { documento_identidad: DOC, asistentes_reales: 5 } });
    return r(res, [[res.status === 422 && /nueva reserva/i.test(res.body.detail ?? ""), `HTTP ${res.status}`]]);
  });
  const cidCheckin = `traza-checkin-${Date.now()}`;
  await caso({ nivel: N, id: "E07", nombre: "Llegan 2 de 3: check-in registrado y Booking notificado", esperado: "ACEPTADA" }, async () => {
    const res = await http("POST", `/v2/admin/reservas/${reserva?.reservation_id}/checkin`, { token: ctx.tokenGuia, correlationId: cidCheckin, body: { documento_identidad: DOC, asistentes_reales: 2 } });
    return r(res, [[res.body.estado_asistencia === "CONFIRMADO_ASISTIDO", `estado ${res.body.estado_asistencia}`], [res.body.booking_notificacion?.estado === "NOTIFICADO", JSON.stringify(res.body.booking_notificacion)]]);
  });
  await caso({ nivel: N, id: "E08", nombre: "Booking recibe el aviso con el código ECT-, el client_id y la misma traza", esperado: "ACEPTADA" }, async () => {
    const aviso = ctx.booking.avisos.find((a) => a.cuerpo.external_order_id === reserva?.reservation_code);
    return {
      observado: aviso ? "ACEPTADA" : "RECHAZADA",
      checks: [
        [aviso?.ruta === `/api/v3/reservas/${reserva?.reservation_code}/checkin`, `ruta ${aviso?.ruta}`],
        [aviso?.cuerpo.client_id === ctx.cliente?.client_id && aviso?.cuerpo.asistentes_reales === 2 && aviso?.cuerpo.estado === "CONFIRMADO_ASISTIDO", JSON.stringify(aviso?.cuerpo)],
        [aviso?.correlationId === cidCheckin, `correlation ${aviso?.correlationId}`],
        [aviso?.apiKey === true, "sin X-API-Key"],
      ],
    };
  });
  await caso({ nivel: N, id: "E09", nombre: "Cancelar después del check-in → 409", esperado: "RECHAZADA" }, async () => {
    const res = await http("POST", `/v3/reservas/${reserva?.reservation_code}/cancel`, { ...K, body: { reason: "tarde" } });
    return r(res, [[res.body.title === "Cancelación No Permitida", `título ${res.body.title}`]]);
  });
  await caso({ nivel: N, id: "E10", nombre: "Comprar más cupos de los que hay → 409 OUT_OF_STOCK", esperado: "RECHAZADA" }, async () => {
    const res = await reservarBooking(t9, 100);
    return r(res, [[res.body.code === "OUT_OF_STOCK", `código ${res.body.code}`]]);
  });

  // ===== Flujo 2: cancelación con reembolso y plazo de 24 h
  const t14 = { fecha, hora: "14:00" };
  let cancelable;
  await caso({ nivel: N, id: "E11", nombre: "Booking cancela a 3 días: reembolso 100 % y cupos restituidos", esperado: "ACEPTADA" }, async () => {
    cancelable = (await reservarBooking(t14, 4)).body;
    const res = await http("POST", `/v3/atracciones/reservas/${cancelable.reservation_id}/cancel`, { ...K, body: { reason: "Cambio de planes" } });
    return r(res, [
      [res.body.refund?.status === "PROCESSED" && res.body.monto_reembolsado === Number(cancelable.total_price), JSON.stringify(res.body.refund)],
      [res.body.cancel_code === `REF-ATR-${cancelable.reservation_code.slice(4)}`, `código ${res.body.cancel_code}`],
      [res.body.stock_restoration?.restored_spots === 4 && (await libres(t14)) === 10, JSON.stringify(res.body.stock_restoration)],
    ]);
  });
  await caso({ nivel: N, id: "E12", nombre: "Repetir la cancelación responde 200 sin sumar cupos otra vez", esperado: "ACEPTADA" }, async () => {
    const res = await http("POST", `/v3/atracciones/reservas/${cancelable?.reservation_id}/cancel`, { ...K, body: {} });
    return r(res, [[res.body.stock_restoration?.status === "ALREADY_RESTORED" && (await libres(t14)) === 10, JSON.stringify(res.body.stock_restoration)]]);
  });
  const corto = turnoDentroDe24h(ctx.horas);
  let cercana;
  await caso({ nivel: N, id: "E13", nombre: "Cancelar a menos de 24 h del turno → 409 Fuera de Plazo", esperado: "RECHAZADA" }, async () => {
    cercana = (await reservarBooking(corto, 1)).body;
    const res = await http("POST", `/v3/atracciones/reservas/${cercana.reservation_id}/cancel`, { ...K, body: { reason: "arrepentido" } });
    return r(res, [[res.body.title === "Cancelación Fuera de Plazo", `título ${res.body.title}`]]);
  });
  await caso({ nivel: N, id: "E14", nombre: "La compensación de la Saga sí cancela dentro de las 24 h", esperado: "ACEPTADA" }, async () => {
    const res = await http("POST", `/v3/atracciones/reservas/${cercana?.reservation_id}/cancel`, { ...K, body: { reason: "SAGA_COMPENSATION_PARTNER_FAILURE", solicitante: "SAGA_ORCHESTRATOR" } });
    return r(res, [[res.body.status === "CANCELLED", `estado ${res.body.status}`]]);
  });

  // ===== Flujo 3: turista en la web (registro, reserva, pago, cancelación)
  const email = `turista.${Date.now()}@ejemplo.test`;
  let token;
  let web;
  await caso({ nivel: N, id: "E15", nombre: "Un turista se registra en la web", esperado: "ACEPTADA" }, async () => {
    const res = await http("POST", "/v2/auth/register", { body: { email, password: "TuristaPruebas2026!", nombre_completo: "Ana Turista", dni: "1755667788", telefono: "0987654321" } });
    token = res.body.access_token;
    return r(res, [[typeof token === "string", "sin sesión"]]);
  });
  await caso({ nivel: N, id: "E16", nombre: "Registrarse con un email ya usado → 409", esperado: "RECHAZADA" }, async () =>
    r(await http("POST", "/v2/auth/register", { body: { email, password: "OtraClave2026!", nombre_completo: "Copia", dni: "1755667799" } })));
  await caso({ nivel: N, id: "E17", nombre: "Reserva 2 cupos de las 14:00 eligiendo el turno", esperado: "ACEPTADA" }, async () => {
    const res = await http("POST", `/v2/atracciones/${atr}/reservations`, { token, headers: idem(), body: { date: fecha, time: "14:00", ticket_count: 2, customer_name: "Ana Turista" } });
    web = res.body;
    return r(res, [[res.body.status === "PENDING" && res.body.time === "14:00", `estado ${res.body.status} turno ${res.body.time}`]]);
  });
  await caso({ nivel: N, id: "E18", nombre: "Pago con tarjeta rechazada (tok_fail) no confirma la reserva", esperado: "RECHAZADA" }, async () => {
    const res = await http("POST", `/v2/atracciones/reservations/${web?.reservation_id}/pay`, { token, body: { card_token: "tok_fail", method: "CREDIT_CARD" } });
    return { observado: res.body.status === "FAILED" ? "RECHAZADA" : clase(res.status), checks: [] };
  });
  await caso({ nivel: N, id: "E19", nombre: "Pago aprobado confirma la reserva", esperado: "ACEPTADA" }, async () => {
    const res = await http("POST", `/v2/atracciones/reservations/${web?.reservation_id}/pay`, { token, body: { card_token: "tok_visa", method: "CREDIT_CARD" } });
    return r(res, [[res.body.status === "SUCCESS", `estado ${res.body.status}`]]);
  });
  await caso({ nivel: N, id: "E20", nombre: "Mis reservas: confirmada y cancelable (faltan más de 24 h)", esperado: "ACEPTADA" }, async () => {
    const res = await http("GET", "/v2/atracciones/reservations", { token });
    const fila = res.body.data?.find((x) => x.reservation_id === web?.reservation_id);
    return r(res, [[fila?.status === "CONFIRMED" && fila?.cancelable === true && fila?.canal === "WEB", JSON.stringify(fila)?.slice(0, 200)]]);
  });
  await caso({ nivel: N, id: "E21", nombre: "Cancelar desde la web: reembolso y cupos de vuelta", esperado: "ACEPTADA" }, async () => {
    const res = await http("POST", `/v2/atracciones/reservations/${web?.reservation_id}/cancel`, { token, headers: idem(), body: { reason: "No podré ir" } });
    return r(res, [[res.body.refund?.status === "PROCESSED" && res.body.stock_restoration?.restored_spots === 2, JSON.stringify(res.body.refund)], [(await libres(t14)) === 10, "el cupo no volvió"]]);
  });
  await caso({ nivel: N, id: "E22", nombre: "Un turista no puede ver la reserva de otro", esperado: "RECHAZADA" }, async () => {
    const otro = await http("POST", "/v2/auth/register", { body: { email: `otro.${Date.now()}@ejemplo.test`, password: "OtroTurista2026!", nombre_completo: "Otro Turista", dni: "1755660000" } });
    return r(await http("GET", `/v2/atracciones/reservations/${web?.reservation_id}`, { token: otro.body.access_token }));
  });
  await caso({ nivel: N, id: "E23", nombre: "Mis reservas sin sesión → 401", esperado: "RECHAZADA" }, async () =>
    r(await http("GET", "/v2/atracciones/reservations")));
  const ayer = fechaEc(-1);
  await caso({ nivel: N, id: "E24", nombre: "Reservar en la web un turno de ayer → 422 DATE_IN_PAST", esperado: "RECHAZADA" }, async () => {
    const antes = (await http("GET", "/v2/atracciones/reservations", { token })).body.data?.length;
    const res = await http("POST", `/v2/atracciones/${atr}/reservations`, { token, headers: idem(), body: { date: ayer, time: "14:00", ticket_count: 1, customer_name: "Ana Turista" } });
    const despues = (await http("GET", "/v2/atracciones/reservations", { token })).body.data?.length;
    return r(res, [[res.status === 422 && res.body.code === "DATE_IN_PAST", `HTTP ${res.status} ${res.body.code}`], [antes === despues, `se creó una reserva (${antes} → ${despues})`]]);
  });
  await caso({ nivel: N, id: "E25", nombre: "Reservar en la web una fecha pasada sin elegir turno → 422", esperado: "RECHAZADA" }, async () => {
    const res = await http("POST", `/v2/atracciones/${atr}/reservations`, { token, headers: idem(), body: { date: "2020-01-01", ticket_count: 2, customer_name: "Ana Turista" } });
    return r(res, [[res.status === 422 && res.body.code === "DATE_IN_PAST", `HTTP ${res.status} ${res.body.code}`]]);
  });
}
