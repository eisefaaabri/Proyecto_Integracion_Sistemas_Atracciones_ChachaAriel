// Pruebas individuales (base de la pirámide): una unidad aislada, sin base de datos ni
// red. Las dependencias externas se reemplazan por dobles (stubs) controlados.
import path from "node:path";
import * as nodeModule from "node:module";
import { pathToFileURL } from "node:url";
import { caso } from "../lib/arnes.mjs";
import { ROOT } from "../lib/entorno.mjs";
import { kappaCohen } from "../lib/kappa.mjs";
import { resolverSinExtension } from "../lib/resolver-front.mjs";

const N = "UNITARIA";
const require = nodeModule.createRequire(path.join(ROOT, "package.json"));
const back = (rel) => require(path.join(ROOT, "dist", rel));
const ok = (checks, mensaje) => ({ observado: "ACEPTADA", checks, mensaje });
const rechazo = (checks, mensaje) => ({ observado: "RECHAZADA", checks, mensaje });

/** Ejecuta fn y clasifica: si lanza error controlado → RECHAZADA. */
function decide(fn, checksSiAcepta = () => []) {
  try {
    const valor = fn();
    return ok(checksSiAcepta(valor));
  } catch (err) {
    return rechazo([], err.message);
  }
}

export async function unitarias() {
  console.log("\n▶ Pruebas individuales (unitarias)");
  const cancel = back("modules/atracciones/cancelacion.util.js");
  const utils = back("modules/atracciones/booking.utils.js");
  const { correoParcial, evento } = back("common/logging/evento.js");
  const { ApiKeyGuard } = back("common/guards/api-key.guard.js");
  const { RolesGuard } = back("modules/auth/roles.guard.js");
  const { BookingCentralClient } = back("modules/atracciones/booking-central.client.js");
  // Los logs de Nest de estas unidades no aportan a la salida de las pruebas.
  require("@nestjs/common").Logger.overrideLogger(false);

  // --- Reglas de cancelación (24 h) y reembolso
  const enHoras = (h) => {
    const d = new Date(Date.now() + h * 3600_000);
    const f = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Guayaquil" }).format(d);
    const hora = new Intl.DateTimeFormat("en-GB", { timeZone: "America/Guayaquil", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
    return [f, hora];
  };
  await caso({ nivel: N, id: "U01", nombre: "Cancelar a 48 h del turno está dentro de plazo", esperado: "ACEPTADA" }, () =>
    cancel.dentroDePlazo(...enHoras(48)) ? ok() : rechazo());
  await caso({ nivel: N, id: "U02", nombre: "Cancelar a 3 h del turno está fuera de plazo", esperado: "RECHAZADA" }, () =>
    cancel.dentroDePlazo(...enHoras(3)) ? ok() : rechazo());
  await caso({ nivel: N, id: "U03", nombre: "Cancelar un turno que ya pasó está fuera de plazo", esperado: "RECHAZADA" }, () =>
    cancel.dentroDePlazo(...enHoras(-5)) ? ok() : rechazo());
  await caso({ nivel: N, id: "U04", nombre: "Límite de cancelación = inicio del turno − 24 h (UTC-5)", esperado: "ACEPTADA" }, () => {
    const lim = cancel.limiteCancelacion("2026-12-10", "09:00").toISOString();
    return ok([[lim === "2026-12-09T14:00:00.000Z", `límite ${lim}`]]);
  });
  await caso({ nivel: N, id: "U05", nombre: "Código de reembolso REF-ATR a partir de ECT-XXXXXX", esperado: "ACEPTADA" }, () => {
    const c = cancel.codigoReembolso("ECT-ABC234");
    return ok([[c === "REF-ATR-ABC234", `código ${c}`]]);
  });
  await caso({ nivel: N, id: "U06", nombre: "Turno con 0 cupos se marca AGOTADO", esperado: "RECHAZADA" }, () => {
    const e = cancel.estadoTurno(0, 12);
    return e === "AGOTADO" ? rechazo() : ok([], `estado ${e}`);
  });
  await caso({ nivel: N, id: "U07", nombre: "Turno con 2 de 12 cupos queda en ULTIMOS_CUPOS", esperado: "ACEPTADA" }, () => {
    const e = cancel.estadoTurno(2, 12);
    return e === "AGOTADO" ? rechazo() : ok([[e === "ULTIMOS_CUPOS", `estado ${e}`]]);
  });
  await caso({ nivel: N, id: "U08", nombre: "Turno con 10 de 12 cupos queda DISPONIBLE", esperado: "ACEPTADA" }, () => {
    const e = cancel.estadoTurno(10, 12);
    return e === "AGOTADO" ? rechazo() : ok([[e === "DISPONIBLE", `estado ${e}`]]);
  });

  // --- Utilidades de horario y formato
  await caso({ nivel: N, id: "U09", nombre: "toHora24('9:00 a.m.') → 09:00", esperado: "ACEPTADA" }, () => {
    const h = utils.toHora24("9:00 a.m.");
    return h ? ok([[h === "09:00", `hora ${h}`]]) : rechazo();
  });
  await caso({ nivel: N, id: "U10", nombre: "toHora24('2:30 p.m.') → 14:30", esperado: "ACEPTADA" }, () => {
    const h = utils.toHora24("2:30 p.m.");
    return h ? ok([[h === "14:30", `hora ${h}`]]) : rechazo();
  });
  await caso({ nivel: N, id: "U11", nombre: "toHora24('25:00') se rechaza", esperado: "RECHAZADA" }, () =>
    utils.toHora24("25:00") ? ok() : rechazo());
  await caso({ nivel: N, id: "U12", nombre: "toHora24('13:00 p.m.') se rechaza", esperado: "RECHAZADA" }, () =>
    utils.toHora24("13:00 p.m.") ? ok() : rechazo());
  await caso({ nivel: N, id: "U13", nombre: "slotId arma slot-YYYYMMDD-HHMM", esperado: "ACEPTADA" }, () => {
    const s = utils.slotId("2026-12-10", "14:00");
    return ok([[s === "slot-20261210-1400", `slot ${s}`]]);
  });
  await caso({ nivel: N, id: "U14", nombre: "UUID_REGEX rechaza un identificador inválido", esperado: "RECHAZADA" }, () =>
    utils.UUID_REGEX.test("no-es-un-uuid") ? ok() : rechazo());
  await caso({ nivel: N, id: "U15", nombre: "problem() arma un Problem Details RFC 7807", esperado: "RECHAZADA" }, () => {
    const e = utils.problem(409, "OUT_OF_STOCK", "sin-cupos", "Sin cupos", "detalle");
    const r = e.getResponse();
    return { observado: e.getStatus() >= 400 ? "RECHAZADA" : "ACEPTADA", checks: [[r.code === "OUT_OF_STOCK" && r.title === "Sin cupos" && /sin-cupos$/.test(r.type), JSON.stringify(r)]] };
  });

  // --- Observabilidad (logs estructurados)
  await caso({ nivel: N, id: "U16", nombre: "correoParcial oculta el correo en los logs", esperado: "ACEPTADA" }, () => {
    const c = correoParcial("maria.flores@epn.edu.ec");
    return ok([[c === "ma***@epn.edu.ec", `correo ${c}`]]);
  });
  await caso({ nivel: N, id: "U17", nombre: "evento() produce JSON con timestamp ISO y correlation_id", esperado: "ACEPTADA" }, () => {
    const j = JSON.parse(evento("prueba.evento", { correlation_id: "c-1" }));
    return ok([[!Number.isNaN(Date.parse(j.timestamp)) && j.event === "prueba.evento" && j.correlation_id === "c-1", JSON.stringify(j)]]);
  });

  // --- Guardas con dobles de prueba (stub de ConfigService, Reflector y contexto HTTP)
  const contexto = (req) => ({ switchToHttp: () => ({ getRequest: () => req }), getHandler: () => null, getClass: () => null });
  const config = (valores) => ({ get: (k) => valores[k] });
  const guard = new ApiKeyGuard(config({ BOOKING_API_KEY: "secreta", NODE_ENV: "production" }));
  await caso({ nivel: N, id: "U18", nombre: "ApiKeyGuard deja pasar la X-API-Key correcta", esperado: "ACEPTADA" }, () =>
    decide(() => guard.canActivate(contexto({ headers: { "x-api-key": "secreta" } }))));
  await caso({ nivel: N, id: "U19", nombre: "ApiKeyGuard rechaza una X-API-Key incorrecta", esperado: "RECHAZADA" }, () =>
    decide(() => guard.canActivate(contexto({ headers: { "x-api-key": "otra" } }))));
  await caso({ nivel: N, id: "U20", nombre: "ApiKeyGuard rechaza sin clave en producción", esperado: "RECHAZADA" }, () =>
    decide(() => new ApiKeyGuard(config({ NODE_ENV: "production" })).canActivate(contexto({ headers: {} }))));
  const roles = (requeridos) => new RolesGuard({ getAllAndOverride: () => requeridos });
  await caso({ nivel: N, id: "U21", nombre: "RolesGuard permite a ADMIN en una ruta de ADMIN", esperado: "ACEPTADA" }, () =>
    roles(["ADMIN"]).canActivate(contexto({ user: { roles: ["ADMIN"] } })) ? ok() : rechazo());
  await caso({ nivel: N, id: "U22", nombre: "RolesGuard bloquea a un TURISTA en una ruta de ADMIN", esperado: "RECHAZADA" }, () =>
    roles(["ADMIN"]).canActivate(contexto({ user: { roles: ["TURISTA"] } })) ? ok() : rechazo());

  // --- Cliente de Booking Central con un fetch simulado (doble de prueba)
  const datos = { external_order_id: "ECT-ABC234", client_id: null, estado: "CONFIRMADO_ASISTIDO", asistentes_reales: 1, admin_id: "guia", fecha_checkin: new Date().toISOString(), observaciones: "prueba" };
  const fetchReal = globalThis.fetch;
  const conFetch = async (responder, fn) => {
    const llamadas = [];
    globalThis.fetch = async (url) => {
      llamadas.push(decodeURIComponent(String(url).split("/reservas/")[1]?.split("/")[0] ?? ""));
      const status = responder(llamadas.at(-1));
      return new Response(JSON.stringify(status === 200 ? { acknowledged: true } : { code: "NOT_FOUND", detail: "no existe" }), { status });
    };
    try {
      return { r: await fn(), llamadas };
    } finally {
      globalThis.fetch = fetchReal;
    }
  };
  const cliente = new BookingCentralClient(config({ BOOKING_CENTRAL_URL: "http://booking.test/api/v3", BOOKING_API_KEY: "x" }));
  await caso({ nivel: N, id: "U23", nombre: "Aviso de check-in se envía con el código ECT-…", esperado: "ACEPTADA" }, async () => {
    const { r, llamadas } = await conFetch(() => 200, () => cliente.notificarCheckin(datos, "c", ["uuid-1", "ORD-ECT-ABC234"]));
    return r.estado === "NOTIFICADO" ? ok([[llamadas.join(",") === "ECT-ABC234", `intentos ${llamadas}`]]) : rechazo();
  });
  await caso({ nivel: N, id: "U24", nombre: "Si Booking responde 404, reintenta con el UUID", esperado: "ACEPTADA" }, async () => {
    const { r, llamadas } = await conFetch((id) => (id === "uuid-1" ? 200 : 404), () => cliente.notificarCheckin(datos, "c", ["uuid-1", "ORD-ECT-ABC234"]));
    return r.estado === "NOTIFICADO" ? ok([[llamadas.join(",") === "ECT-ABC234,uuid-1", `intentos ${llamadas}`]]) : rechazo();
  });
  await caso({ nivel: N, id: "U25", nombre: "Si Booking no reconoce ningún ID, el aviso queda RECHAZADO", esperado: "RECHAZADA" }, async () => {
    const { r, llamadas } = await conFetch(() => 404, () => cliente.notificarCheckin(datos, "c", ["uuid-1", "ORD-ECT-ABC234"]));
    return r.estado === "RECHAZADO" ? rechazo([[llamadas.length === 3, `intentos ${llamadas}`]]) : ok([], r.estado);
  });

  // --- Utilidades del frontend (importadas sin modificarlas)
  // registerHooks (Node 22.15+) o, en versiones anteriores, el hook asíncrono.
  if (nodeModule.registerHooks) nodeModule.registerHooks({ resolve: resolverSinExtension });
  else nodeModule.register("./lib/resolver-front.mjs", pathToFileURL(path.join(ROOT, "pruebas", "/")));
  const front = (rel) => import(pathToFileURL(path.join(ROOT, "FRONT-END-IS", "src", rel)).href);
  const { buildReservationPayload } = await front("utils/reservationPayload.js");
  const { isUuidV4 } = await front("utils/jwt.js");
  const { formatPrice } = await front("utils/atraccion.js");
  await caso({ nivel: N, id: "U26", nombre: "Frontend: payload de reserva válido incluye el turno", esperado: "ACEPTADA" }, () =>
    decide(() => buildReservationPayload({ date: "2026-12-10", time: "09:00", ticketCount: 2, customerName: "Ana Pruebas" }),
      (p) => [[p.time === "09:00" && p.ticket_count === 2 && p.date === "2026-12-10", JSON.stringify(p)]]));
  await caso({ nivel: N, id: "U27", nombre: "Frontend: fecha inválida se rechaza antes de llamar a la API", esperado: "RECHAZADA" }, () =>
    decide(() => buildReservationPayload({ date: "10/12/2026", ticketCount: 1, customerName: "Ana Pruebas" })));
  await caso({ nivel: N, id: "U28", nombre: "Frontend: 0 pasajeros se rechaza", esperado: "RECHAZADA" }, () =>
    decide(() => buildReservationPayload({ date: "2026-12-10", ticketCount: 0, customerName: "Ana Pruebas" })));
  await caso({ nivel: N, id: "U29", nombre: "Frontend: isUuidV4 rechaza un id que no es v4", esperado: "RECHAZADA" }, () =>
    isUuidV4("11111111-1111-1111-1111-111111111111") ? ok() : rechazo());
  await caso({ nivel: N, id: "U30", nombre: "Frontend: formatPrice muestra el precio en USD", esperado: "ACEPTADA" }, () => {
    const p = formatPrice(60);
    return ok([[/60/.test(p) && /\$|USD/.test(p), `precio ${p}`]]);
  });

  // --- Validación del propio cálculo de Kappa con un ejemplo de referencia:
  // 2×2 con 20/5/10/15 → Po = 0,70, Pe = 0,50, κ = 0,40.
  await caso({ nivel: N, id: "U31", nombre: "Kappa de Cohen da 0,40 en el ejemplo de referencia 2×2", esperado: "ACEPTADA" }, () => {
    const pares = [
      ...Array(20).fill({ esperado: "A", observado: "A" }),
      ...Array(5).fill({ esperado: "A", observado: "B" }),
      ...Array(10).fill({ esperado: "B", observado: "A" }),
      ...Array(15).fill({ esperado: "B", observado: "B" }),
    ];
    const k = kappaCohen(pares);
    const cerca = (a, b) => Math.abs(a - b) < 1e-9;
    return ok([[cerca(k.kappa, 0.4) && cerca(k.po, 0.7) && cerca(k.pe, 0.5), `κ ${k.kappa} Po ${k.po} Pe ${k.pe}`]]);
  });
}
