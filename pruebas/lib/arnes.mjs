// Arnés mínimo de pruebas: cada caso declara el resultado ESPERADO (oráculo) y la
// prueba devuelve el OBSERVADO. Ambos alimentan el Kappa de Cohen.
//
// Categorías:
//   ACEPTADA  → el sistema acepta la operación o la entrada (HTTP 2xx, función válida)
//   RECHAZADA → el sistema la rechaza de forma controlada (HTTP 4xx, validación)
//   ERROR     → fallo no controlado (HTTP 5xx, excepción inesperada, sin respuesta)
// Si la categoría coincide pero falla alguna verificación de detalle, el observado se
// registra como DISCREPANTE para que también baje la concordancia.

export const resultados = [];
export const latencias = [];

export function clase(status) {
  if (status >= 200 && status < 300) return "ACEPTADA";
  if (status >= 400 && status < 500) return "RECHAZADA";
  return "ERROR";
}

export async function caso({ nivel, id, nombre, esperado }, ejecutar) {
  const inicio = performance.now();
  let observado;
  let fallos = [];
  let mensaje = null;
  try {
    const r = await ejecutar();
    observado = r.observado;
    fallos = (r.checks ?? []).filter(([ok]) => !ok).map(([, msg]) => msg);
    mensaje = r.mensaje ?? null;
  } catch (err) {
    observado = "ERROR";
    mensaje = err?.message ?? String(err);
  }
  if (observado === esperado && fallos.length) observado = "DISCREPANTE";
  const paso = observado === esperado;
  const ms = Math.round(performance.now() - inicio);
  resultados.push({ nivel, id, nombre, esperado, observado, paso, ms, fallos, mensaje });
  const marca = paso ? "\x1b[32m✔\x1b[0m" : "\x1b[31m✘\x1b[0m";
  console.log(`  ${marca} ${id} ${nombre} \x1b[2m(${esperado} → ${observado}, ${ms} ms)\x1b[0m`);
  if (!paso) for (const f of [...fallos, mensaje].filter(Boolean)) console.log(`      \x1b[31m${f}\x1b[0m`);
}

/** Cliente HTTP de las pruebas: mide la latencia (SLI) y envía un X-Correlation-Id. */
export function crearHttp(baseUrl) {
  return async (method, ruta, { body, token, apiKey, headers = {}, correlationId } = {}) => {
    const cid = correlationId ?? `prueba-${crypto.randomUUID()}`;
    const inicio = performance.now();
    let res;
    try {
      res = await fetch(baseUrl + ruta, {
        method,
        headers: {
          "Content-Type": "application/json",
          "X-Correlation-Id": cid,
          ...(token && { Authorization: `Bearer ${token}` }),
          ...(apiKey && { "X-API-Key": apiKey }),
          ...headers,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(30_000),
      });
    } catch (err) {
      return { status: 0, body: { error: err.message }, headers: new Headers(), ms: 0, cid };
    }
    const ms = Math.round(performance.now() - inicio);
    latencias.push({ ruta: `${method} ${ruta.replace(/[0-9a-f-]{36}|ECT-[A-Z0-9]{6}/g, ":id")}`, ms, status: res.status });
    const texto = await res.text();
    let json;
    try {
      json = texto ? JSON.parse(texto) : {};
    } catch {
      json = { texto };
    }
    return { status: res.status, body: json, headers: res.headers, ms, cid };
  };
}

export const idem = () => ({ "Idempotency-Key": crypto.randomUUID() });

/** Fecha (YYYY-MM-DD) en hora de Ecuador desplazada n días. */
export const fechaEc = (dias = 0) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "America/Guayaquil" }).format(new Date(Date.now() + dias * 864e5));

export const slotId = (fecha, hora) => `slot-${fecha.replace(/-/g, "")}-${hora.replace(":", "")}`;

/** Primer turno (fecha y hora) que empieza dentro de las próximas 24 h. */
export function turnoDentroDe24h(horas) {
  for (const d of [0, 1]) {
    for (const h of horas) {
      const fecha = fechaEc(d);
      const t = Date.parse(`${fecha}T${h}:00-05:00`);
      if (t > Date.now() + 10 * 60_000 && t < Date.now() + 24 * 3600_000) return { fecha, hora: h };
    }
  }
  return null;
}
