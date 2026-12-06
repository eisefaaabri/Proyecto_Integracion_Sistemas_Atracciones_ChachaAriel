// Pruebas de integración (medio de la pirámide): el backend real (controladores,
// servicios, guardas, TypeORM) contra la base de pruebas, verificando que los módulos
// colaboran y que el efecto queda en las tablas. Incluye un contrato consumidor
// (lo que Booking espera de la API v3) y la observabilidad de la Semana 10.
import { caso, clase, idem, fechaEc } from "../lib/arnes.mjs";
import { CLAVE_BOOKING, PASSWORD, consultar } from "../lib/entorno.mjs";

const N = "INTEGRACION";
const r = (res, checks = []) => ({ observado: clase(res.status), checks, mensaje: res.status >= 400 ? JSON.stringify(res.body).slice(0, 200) : null });

// Campos que Booking (consumidor) usa de una reserva v3: si alguno desaparece o cambia
// de tipo, la integración se rompe aunque la API siga respondiendo 200.
const CONTRATO_RESERVA_V3 = {
  reservation_id: "string",
  reservation_code: "string",
  external_order_id: "string",
  status: "string",
  slot_id: "string",
  date: "string",
  ticket_count: "number",
  voucher_qr_payload: "string",
  cancelable_until: "string",
  _links: "object",
};
const CONTRATO_CLIENTE_V3 = { client_id: "string", nombre: "string", email: "string" };

const cumple = (obj, contrato) =>
  Object.entries(contrato).filter(([k, t]) => typeof obj?.[k] !== t).map(([k, t]) => `${k} debía ser ${t}`);

export async function integracion(ctx) {
  console.log("\n▶ Pruebas de integración");
  const { http, dbUrl } = ctx;
  const K = { apiKey: CLAVE_BOOKING };

  // --- Salud y observabilidad
  await caso({ nivel: N, id: "I01", nombre: "Health v3 informa la base de datos conectada", esperado: "ACEPTADA" }, async () => {
    const res = await http("GET", "/v3/health");
    return r(res, [[res.body.database_connected === true && res.body.dependencies?.database?.status === "UP", JSON.stringify(res.body.dependencies)]]);
  });
  await caso({ nivel: N, id: "I02", nombre: "El X-Correlation-Id enviado vuelve en la respuesta", esperado: "ACEPTADA" }, async () => {
    const res = await http("GET", "/v3/health", { correlationId: "traza-prueba-0001" });
    return r(res, [[res.headers.get("x-correlation-id") === "traza-prueba-0001", `header ${res.headers.get("x-correlation-id")}`]]);
  });
  await caso({ nivel: N, id: "I03", nombre: "El backend registra la petición en un log JSON con ese correlation_id", esperado: "ACEPTADA" }, async () => {
    const cid = `traza-log-${Date.now()}`;
    const res = await http("GET", "/v2/atracciones?page=1&limit=1", { correlationId: cid });
    await new Promise((ok) => setTimeout(ok, 300));
    const linea = ctx.lineas.find((l) => l.includes(`"correlation_id":"${cid}"`) && l.includes('"event":"http.request"'));
    return r(res, [[Boolean(linea), "no apareció la línea http.request con ese correlation_id"]]);
  });

  // --- Autenticación (JWT) con usuarios reales de la base
  await caso({ nivel: N, id: "I04", nombre: "Login del administrador devuelve un JWT", esperado: "ACEPTADA" }, async () => {
    const res = await http("POST", "/v2/auth/login", { body: { email: ctx.correos.ADMIN, password: PASSWORD } });
    ctx.tokenAdmin = res.body.access_token;
    return r(res, [[typeof res.body.access_token === "string", "sin access_token"]]);
  });
  await caso({ nivel: N, id: "I05", nombre: "Login con contraseña incorrecta se rechaza", esperado: "RECHAZADA" }, async () =>
    r(await http("POST", "/v2/auth/login", { body: { email: ctx.correos.ADMIN, password: "incorrecta123" } })));
  await caso({ nivel: N, id: "I06", nombre: "Login del operador (guía)", esperado: "ACEPTADA" }, async () => {
    const res = await http("POST", "/v2/auth/login", { body: { email: ctx.correos.OPERADOR, password: PASSWORD } });
    ctx.tokenGuia = res.body.access_token;
    return r(res, [[res.body.user?.rol === "OPERADOR", `rol ${res.body.user?.rol}`]]);
  });

  // --- Catálogo + inventario + sincronización de turnos
  await caso({ nivel: N, id: "I07", nombre: "Admin crea una atracción con cupo 10 por turno", esperado: "ACEPTADA" }, async () => {
    const res = await http("POST", "/v2/atracciones", {
      token: ctx.tokenAdmin,
      body: { nombre: "Atracción de Pruebas Automatizadas", descripcion: "Creada por el script de pruebas", precio_base: 25, capacidad_diaria: 10, codigo_aeropuerto: "UIO", estado: "ACTIVA", duracion_horas: 3, incluye: ["Guía"] },
    });
    ctx.atraccion = res.body;
    const horarios = res.status < 300 ? await consultar(dbUrl, `SELECT to_char(h.hor_hora,'HH24:MI') hora, h.hor_cupo FROM ms_inventory.horario h JOIN ms_catalog.atraccion a ON a.atr_id=h.atr_id WHERE a.atr_uuid=$1 ORDER BY 1`, [res.body.id]) : [];
    ctx.horas = horarios.map((h) => h.hora);
    return r(res, [[horarios.length === 2 && horarios.every((h) => h.hor_cupo === 10), `turnos en la base: ${JSON.stringify(horarios)}`]]);
  });
  await caso({ nivel: N, id: "I08", nombre: "Un operador no puede crear atracciones", esperado: "RECHAZADA" }, async () =>
    r(await http("POST", "/v2/atracciones", { token: ctx.tokenGuia, body: { nombre: "No", descripcion: "x", precio_base: 1, capacidad_diaria: 1, codigo_aeropuerto: "UIO" } })));
  await caso({ nivel: N, id: "I09", nombre: "Crear una atracción con precio negativo se rechaza (validación)", esperado: "RECHAZADA" }, async () =>
    r(await http("POST", "/v2/atracciones", { token: ctx.tokenAdmin, body: { nombre: "X", descripcion: "x", precio_base: -5, capacidad_diaria: 5, codigo_aeropuerto: "UIO" } })));
  await caso({ nivel: N, id: "I10", nombre: "Disponibilidad v2 devuelve los turnos con su cupo", esperado: "ACEPTADA" }, async () => {
    const res = await http("GET", `/v2/atracciones/${ctx.atraccion.id}/availability?date=${fechaEc(3)}`);
    return r(res, [[res.body.slots?.length === 2 && res.body.slots.every((s) => s.available_spots === 10), JSON.stringify(res.body.slots)]]);
  });
  await caso({ nivel: N, id: "I11", nombre: "Stock en vivo del panel para el operador", esperado: "ACEPTADA" }, async () => {
    const res = await http("GET", `/v2/admin/stock?fecha=${fechaEc(3)}`, { token: ctx.tokenGuia });
    const a = res.body.data?.find((x) => x.atraccion_id === ctx.atraccion.id);
    return r(res, [[a?.totales?.disponible === 20, `totales ${JSON.stringify(a?.totales)}`]]);
  });
  await caso({ nivel: N, id: "I12", nombre: "Stock en vivo bloqueado sin sesión", esperado: "RECHAZADA" }, async () =>
    r(await http("GET", "/v2/admin/stock")));

  // --- Módulo Clientes (API v3 para Booking)
  await caso({ nivel: N, id: "I13", nombre: "Clientes v3 exige X-API-Key", esperado: "RECHAZADA" }, async () =>
    r(await http("GET", "/v3/clientes?email=a@b.com")));
  await caso({ nivel: N, id: "I14", nombre: "Booking registra un turista (201) y queda con perfil de facturación", esperado: "ACEPTADA" }, async () => {
    const res = await http("POST", "/v3/clientes", { ...K, body: { nombre: "Pepito Pruebas", email: "pepito.pruebas@ejemplo.test", identificacion: "1712345678", telefono: "0991234567" } });
    ctx.cliente = res.body;
    const fact = res.status === 201 ? await consultar(dbUrl, `SELECT d.dfa_identificacion FROM ms_billing_profile.dato_facturacion d JOIN ms_identity.usuario u ON u.usu_id=d.usu_id WHERE u.usu_uuid=$1`, [res.body.client_id]) : [];
    return r(res, [[res.status === 201, `HTTP ${res.status}`], [fact.length === 1, "sin perfil de facturación"], ...cumple(res.body, CONTRATO_CLIENTE_V3).map((m) => [false, m])]);
  });
  await caso({ nivel: N, id: "I15", nombre: "Registrar otra vez al mismo turista no lo duplica (200, mismo id)", esperado: "ACEPTADA" }, async () => {
    const res = await http("POST", "/v3/clientes", { ...K, body: { nombre: "Pepito Pruebas", email: "PEPITO.PRUEBAS@ejemplo.test", identificacion: "1712345678" } });
    return r(res, [[res.status === 200 && res.body.client_id === ctx.cliente.client_id, `HTTP ${res.status} id ${res.body.client_id}`]]);
  });
  await caso({ nivel: N, id: "I16", nombre: "Consultar el turista por identificación", esperado: "ACEPTADA" }, async () => {
    const res = await http("GET", "/v3/clientes?identificacion=1712345678", K);
    return r(res, [[res.body.client_id === ctx.cliente.client_id, "otro client_id"]]);
  });
  await caso({ nivel: N, id: "I17", nombre: "Email de un turista con cédula de otro → 409", esperado: "RECHAZADA" }, async () => {
    await http("POST", "/v3/clientes", { ...K, body: { nombre: "Otra Persona", email: "otra.persona@ejemplo.test", identificacion: "1799999991" } });
    const res = await http("POST", "/v3/clientes", { ...K, body: { nombre: "Mezcla", email: "pepito.pruebas@ejemplo.test", identificacion: "1799999991" } });
    return r(res, [[res.status === 409, `HTTP ${res.status}`]]);
  });
  await caso({ nivel: N, id: "I18", nombre: "Panel: Clientes lista al turista, no al personal", esperado: "ACEPTADA" }, async () => {
    const res = await http("GET", "/v2/admin/clientes", { token: ctx.tokenAdmin });
    const correos = (res.body.data ?? []).map((c) => c.email);
    return r(res, [[correos.includes("pepito.pruebas@ejemplo.test") && !correos.includes(ctx.correos.ADMIN), `correos ${correos}`]]);
  });
  await caso({ nivel: N, id: "I19", nombre: "Panel: un operador no puede gestionar Personal", esperado: "RECHAZADA" }, async () =>
    r(await http("GET", "/v2/admin/personal", { token: ctx.tokenGuia })));

  // --- Contrato consumidor de Booking sobre una reserva real
  await caso({ nivel: N, id: "I20", nombre: "Contrato v3: la reserva trae los campos que consume Booking", esperado: "ACEPTADA" }, async () => {
    const fecha = fechaEc(4);
    const res = await http("POST", "/v3/reservas", {
      ...K,
      headers: idem(),
      body: { attraction_id: ctx.atraccion.id, slot_id: `slot-${fecha.replace(/-/g, "")}-0900`, date: fecha, adult_count: 1, payment_method: { method: "CREDIT_CARD" }, customer: { full_name: "Contrato Pruebas", email: "contrato@ejemplo.test", document_id: "1700000001" } },
    });
    return r(res, cumple(res.body, CONTRATO_RESERVA_V3).map((m) => [false, m]));
  });

  await caso({ nivel: N, id: "I21", nombre: "Aeropuertos habilitados, ordenados por número de atracciones", esperado: "ACEPTADA" }, async () => {
    const res = await http("GET", "/v2/aeropuertos");
    const d = res.body.data ?? [];
    const ordenado = d.every((a, i) => i === 0 || d[i - 1].atracciones >= a.atracciones);
    return r(res, [
      [d.length === 7, `aeropuertos: ${d.length}`],
      [d[0]?.codigo === "UIO" && d[0]?.atracciones >= 1, `primero: ${JSON.stringify(d[0])}`],
      [ordenado, "no está ordenado por atracciones"],
      [d.every((a) => /^[A-Z]{3}$/.test(a.codigo) && a.ciudad && a.provincia), "código, ciudad o provincia inválidos"],
    ]);
  });
}
