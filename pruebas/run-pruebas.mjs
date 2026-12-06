#!/usr/bin/env node
// Corre las pruebas unitarias, de integración y E2E de Ecuatravel y calcula el
// coeficiente Kappa de Cohen entre el resultado esperado y el observado.
// No modifica el backend ni el frontend; usa una base de pruebas desechable.
//
// Uso:   node pruebas/run-pruebas.mjs [--solo=unitarias|integracion|e2e] [--conservar-bd] [--sin-bus]
// Requiere: Docker Desktop con el PostgreSQL local (docker compose up -d). Si además hay un
// RabbitMQ local (docker compose --profile demo up -d), se prueba el bus de eventos.
import fs from "node:fs";
import path from "node:path";
import { resultados, latencias, crearHttp } from "./lib/arnes.mjs";
import { kappaCohen } from "./lib/kappa.mjs";
import {
  ROOT, BD_PRUEBAS, compilarSiHaceFalta, crearBaseDePruebas, borrarBaseDePruebas,
  arrancarBackend, arrancarBookingSimulado, sembrarPersonal, prepararRabbitLocal,
} from "./lib/entorno.mjs";
import { unitarias } from "./suites/unitarias.mjs";
import { integracion } from "./suites/integracion.mjs";
import { e2e } from "./suites/e2e.mjs";
import { busEventos } from "./suites/bus-eventos.mjs";

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, "").split("=")).map(([k, v]) => [k, v ?? true]));
const PUERTO = Number(args.puerto ?? 3099);
const PUERTO_BOOKING = PUERTO + 1;
const SALIDA = path.join(ROOT, "pruebas", "resultados");
const corre = (suite) => !args.solo || args.solo === suite;
const sello = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);

const pct = (x) => `${(x * 100).toFixed(1)} %`;
const percentil = (valores, p) => {
  if (!valores.length) return 0;
  const o = [...valores].sort((a, b) => a - b);
  return o[Math.min(o.length - 1, Math.ceil((p / 100) * o.length) - 1)];
};

async function main() {
  fs.mkdirSync(SALIDA, { recursive: true });
  console.log(`\n=== Pruebas automatizadas Ecuatravel · ${new Date().toLocaleString("es-EC")} ===`);
  compilarSiHaceFalta();

  if (corre("unitarias")) await unitarias();

  let entorno = null;
  if (corre("integracion") || corre("e2e")) {
    console.log(`\n▶ Preparando entorno aislado (base ${BD_PRUEBAS}, backend :${PUERTO}, Booking simulado :${PUERTO_BOOKING})`);
    const dbUrl = await crearBaseDePruebas();
    const booking = await arrancarBookingSimulado(PUERTO_BOOKING);
    const rabbitmqUrl = args["sin-bus"] ? null : await prepararRabbitLocal();
    console.log(rabbitmqUrl ? "  Bus de eventos: RabbitMQ local detectado, se prueba encendido." : "  Bus de eventos: apagado (sin RabbitMQ local).");
    const backend = await arrancarBackend({ databaseUrl: dbUrl, puerto: PUERTO, urlBookingCentral: booking.url, archivoLog: path.join(SALIDA, `backend-${sello}.log`), rabbitmqUrl });
    const correos = await sembrarPersonal(dbUrl);
    entorno = { dbUrl, booking, backend };
    const ctx = { http: crearHttp(backend.base), dbUrl, booking, lineas: backend.lineas, correos, rabbitmqUrl };
    try {
      await integracion(ctx);
      if (corre("e2e")) {
        if (!ctx.atraccion?.id || !ctx.tokenGuia) console.log("\n  E2E omitidas: la integración no dejó lista la atracción o la sesión del guía.");
        else await e2e(ctx);
      }
      if (rabbitmqUrl && corre("integracion")) await busEventos(ctx);
    } finally {
      backend.cerrar();
      booking.cerrar();
      if (!args["conservar-bd"]) await borrarBaseDePruebas().catch(() => {});
    }
  }

  return informe();
}

function informe() {
  const niveles = ["UNITARIA", "INTEGRACION", "E2E"].filter((n) => resultados.some((r) => r.nivel === n));
  const porNivel = niveles.map((n) => {
    const rs = resultados.filter((r) => r.nivel === n);
    return { nivel: n, casos: rs.length, pasaron: rs.filter((r) => r.paso).length, kappa: kappaCohen(rs) };
  });
  const global = kappaCohen(resultados);
  const ms = latencias.map((l) => l.ms);
  const sli = {
    peticiones: latencias.length,
    p50_ms: percentil(ms, 50),
    p95_ms: percentil(ms, 95),
    errores_5xx: latencias.filter((l) => l.status >= 500).length,
    slo_p95_ms: 1000,
  };
  sli.cumple_slo = sli.p95_ms <= sli.slo_p95_ms && sli.errores_5xx === 0;

  console.log("\n=== Resumen ===");
  console.table(porNivel.map((p) => ({ Nivel: p.nivel, Casos: p.casos, Pasaron: p.pasaron, Kappa: p.kappa.kappa.toFixed(3), Concordancia: p.kappa.interpretacion })));
  console.log(`Matriz de confusión global (filas = esperado, columnas = observado):`);
  console.table(global.matriz);
  console.log(`Kappa de Cohen global: κ = ${global.kappa.toFixed(3)} (${global.interpretacion}) · Po = ${pct(global.po)} · Pe = ${pct(global.pe)} · n = ${global.n}`);
  console.log(`SLI de latencia: p50 ${sli.p50_ms} ms · p95 ${sli.p95_ms} ms · 5xx ${sli.errores_5xx} → SLO (p95 ≤ ${sli.slo_p95_ms} ms y sin 5xx): ${sli.cumple_slo ? "cumple" : "no cumple"}`);

  const fallidos = resultados.filter((r) => !r.paso);
  const reporte = { fecha: new Date().toISOString(), global, porNivel, sli, casos: resultados };
  fs.writeFileSync(path.join(SALIDA, `reporte-${sello}.json`), JSON.stringify(reporte, null, 2));
  fs.writeFileSync(path.join(SALIDA, `reporte-${sello}.md`), markdown(reporte, fallidos));
  console.log(`\nReporte: pruebas/resultados/reporte-${sello}.md (y .json)`);
  return fallidos.length ? 1 : 0;
}

function markdown({ fecha, global, porNivel, sli, casos }, fallidos) {
  const fila = (c) => `| ${c.id} | ${c.nivel} | ${c.nombre.replace(/\|/g, "/")} | ${c.esperado} | ${c.observado} | ${c.paso ? "✔" : "✘"} |`;
  const cats = global.categorias;
  return [
    `# Resultados de pruebas automatizadas · Ecuatravel`,
    ``,
    `Fecha: ${fecha}`,
    ``,
    `## Kappa de Cohen (esperado vs. observado)`,
    ``,
    `| Nivel | Casos | Pasaron | κ | Concordancia (Landis y Koch) |`,
    `|---|---|---|---|---|`,
    ...porNivel.map((p) => `| ${p.nivel} | ${p.casos} | ${p.pasaron} | ${p.kappa.kappa.toFixed(3)} | ${p.kappa.interpretacion} |`),
    `| **Global** | **${global.n}** | **${casos.filter((c) => c.paso).length}** | **${global.kappa.toFixed(3)}** | **${global.interpretacion}** |`,
    ``,
    `Po = ${pct(global.po)} · Pe = ${pct(global.pe)} · κ = (Po − Pe) / (1 − Pe)`,
    ``,
    `### Matriz de confusión (filas = esperado, columnas = observado)`,
    ``,
    `| | ${cats.join(" | ")} |`,
    `|---|${cats.map(() => "---").join("|")}|`,
    ...cats.map((e) => `| **${e}** | ${cats.map((o) => global.matriz[e][o]).join(" | ")} |`),
    ``,
    `## Observabilidad: SLI de latencia`,
    ``,
    `${sli.peticiones} peticiones HTTP · p50 ${sli.p50_ms} ms · p95 ${sli.p95_ms} ms · respuestas 5xx: ${sli.errores_5xx}.`,
    `SLO: p95 ≤ ${sli.slo_p95_ms} ms y sin errores 5xx → **${sli.cumple_slo ? "cumple" : "no cumple"}**.`,
    ``,
    `## Casos`,
    ``,
    `| Id | Nivel | Caso | Esperado | Observado | Resultado |`,
    `|---|---|---|---|---|---|`,
    ...casos.map(fila),
    ...(fallidos.length
      ? [``, `## Casos con diferencias`, ``, ...fallidos.map((c) => `- **${c.id}** ${c.nombre}: ${[...c.fallos, c.mensaje].filter(Boolean).join(" · ")}`)]
      : []),
    ``,
  ].join("\n");
}

main()
  .then((codigo) => process.exit(codigo))
  .catch((err) => {
    console.error(`\n✘ No se pudieron correr las pruebas: ${err.message}`);
    process.exit(2);
  });
