// Entorno aislado para integración y E2E. No toca el código ni las bases reales:
//  - base desechable "ecuatravel_pruebas" en el PostgreSQL LOCAL (Docker), creada en
//    cada corrida; las migraciones del backend la construyen al arrancar;
//  - el backend compilado (dist/) en un puerto propio, con claves de prueba y sin
//    enviar stock ni avisos al Booking real;
//  - un Booking Central simulado (doble de prueba) que registra los avisos de check-in.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";

export const ROOT = path.resolve(import.meta.dirname, "..", "..");
const require = createRequire(path.join(ROOT, "package.json"));
const { Client } = require("pg");
const bcrypt = require("bcrypt");

export const BD_PRUEBAS = "ecuatravel_pruebas";
export const CLAVE_BOOKING = "clave-pruebas-booking-0001";
export const PASSWORD = "ClavePruebas2026!";

function leerEnv() {
  const archivo = path.join(ROOT, ".env");
  if (!fs.existsSync(archivo)) return {};
  return Object.fromEntries(
    fs.readFileSync(archivo, "utf8").split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => {
      const i = l.indexOf("=");
      return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, "")];
    }),
  );
}

/** URL del PostgreSQL local; se niega a continuar si no es localhost. */
function urlLocal(baseDatos) {
  const base = process.env.PRUEBAS_DATABASE_URL ?? leerEnv().DATABASE_URL ?? "postgresql://postgres:postgres@localhost:5432/booking_db";
  const u = new URL(base.replace(/\?.*$/, ""));
  if (!["localhost", "127.0.0.1"].includes(u.hostname))
    throw new Error(`Las pruebas solo corren contra un PostgreSQL local (recibido: ${u.hostname}).`);
  u.pathname = `/${baseDatos}`;
  return u.toString();
}

export async function crearBaseDePruebas() {
  const admin = new Client({ connectionString: urlLocal("postgres") });
  try {
    await admin.connect();
  } catch (err) {
    throw new Error(`No hay PostgreSQL local en localhost:5432 (¿Docker Desktop abierto?): ${err.message}`);
  }
  await admin.query(`DROP DATABASE IF EXISTS ${BD_PRUEBAS} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${BD_PRUEBAS}`);
  await admin.end();
  return urlLocal(BD_PRUEBAS);
}

export async function borrarBaseDePruebas() {
  const admin = new Client({ connectionString: urlLocal("postgres") });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${BD_PRUEBAS} WITH (FORCE)`);
  await admin.end();
}

export function compilarSiHaceFalta() {
  if (fs.existsSync(path.join(ROOT, "dist", "main.js"))) return;
  console.log("  Compilando el backend (npm run build)…");
  const r = spawnSync(process.platform === "win32" ? "npm.cmd" : "npm", ["run", "build"], { cwd: ROOT, stdio: "inherit", shell: true });
  if (r.status !== 0) throw new Error("No se pudo compilar el backend.");
}

/** Arranca dist/main.js; sus logs estructurados se guardan para las pruebas de observabilidad. */
export async function arrancarBackend({ databaseUrl, puerto, urlBookingCentral, archivoLog, rabbitmqUrl = null }) {
  const log = fs.createWriteStream(archivoLog);
  const lineas = [];
  const proceso = spawn(process.execPath, [path.join(ROOT, "dist", "main.js")], {
    cwd: ROOT,
    env: {
      ...process.env,
      DATABASE_URL: databaseUrl,
      DB_SSL: "false",
      DB_SYNCHRONIZE: "false",
      PORT: String(puerto),
      HOST: "127.0.0.1",
      NODE_ENV: "development",
      JWT_SECRET: "jwt-secreto-solo-para-pruebas-automatizadas",
      VOUCHER_SECRET: "voucher-secreto-solo-para-pruebas",
      BOOKING_API_KEY: CLAVE_BOOKING,
      BOOKING_CENTRAL_URL: urlBookingCentral,
      BOOKING_CENTRAL_API_KEY: "",
      BOOKING_STOCK_TRANSPORT: "",
      BOOKING_REST_STOCK_URL: "",
      BOOKING_HUB_REST_URL: "",
      BOOKING_GRPC_URL: "",
      BOOKING_HUB_GRPC_HOST: "",
      BOOKING_GRPC_SYNC_DIAS: "0",
      RABBITMQ_URL: rabbitmqUrl ?? "",
      EVENT_BUS_ENABLED: rabbitmqUrl ? "true" : "false",
      CORS_ORIGINS: "",
    },
  });
  const guardar = (chunk) => {
    const texto = chunk.toString().replace(/\x1b\[[0-9;]*m/g, "");
    log.write(texto);
    lineas.push(...texto.split(/\r?\n/).filter(Boolean));
  };
  proceso.stdout.on("data", guardar);
  proceso.stderr.on("data", guardar);

  const base = `http://127.0.0.1:${puerto}/api`;
  for (let i = 0; i < 90; i++) {
    if (proceso.exitCode !== null) throw new Error(`El backend terminó al arrancar. Revisa ${archivoLog}`);
    try {
      const r = await fetch(`${base}/v3/health`, { signal: AbortSignal.timeout(2000) });
      if (r.status === 200 || r.status === 503) return { proceso, base, lineas, cerrar: () => cerrar(proceso, log) };
    } catch {
      // aún arrancando
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  cerrar(proceso, log);
  throw new Error(`El backend no respondió en 90 s. Revisa ${archivoLog}`);
}

function cerrar(proceso, log) {
  if (proceso.exitCode === null) proceso.kill();
  log.end();
}

/** Booking Central simulado: responde 200 y guarda cada aviso de check-in recibido. */
export function arrancarBookingSimulado(puerto) {
  const avisos = [];
  const servidor = http.createServer((req, res) => {
    let cuerpo = "";
    req.on("data", (c) => (cuerpo += c));
    req.on("end", () => {
      let json = {};
      try {
        json = JSON.parse(cuerpo || "{}");
      } catch {
        // cuerpo no JSON
      }
      avisos.push({
        metodo: req.method,
        ruta: req.url,
        correlationId: req.headers["x-correlation-id"] ?? null,
        apiKey: Boolean(req.headers["x-api-key"]),
        cuerpo: json,
      });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ acknowledged: true, status: "CONFIRMADO_ASISTIDO" }));
    });
  });
  return new Promise((ok) => servidor.listen(puerto, "127.0.0.1", () => ok({ avisos, cerrar: () => servidor.close(), url: `http://127.0.0.1:${puerto}/api/v3` })));
}

/** Usuarios semilla (admin y operador) creados directo en la base de pruebas. */
export async function sembrarPersonal(databaseUrl) {
  const db = new Client({ connectionString: databaseUrl });
  await db.connect();
  const hash = await bcrypt.hash(PASSWORD, 10);
  const personas = [
    { correo: "admin.pruebas@ecuatravel.test", nombre: "Admin", apellido: "Pruebas", rol: "ADMIN" },
    { correo: "guia.pruebas@ecuatravel.test", nombre: "Guía", apellido: "Pruebas", rol: "OPERADOR" },
  ];
  for (const p of personas) {
    const { rows } = await db.query(
      `INSERT INTO ms_identity.usuario (usu_correo, usu_password, usu_nombre, usu_apellido, usu_activo)
       VALUES ($1, $2, $3, $4, TRUE) RETURNING usu_id`,
      [p.correo, hash, p.nombre, p.apellido],
    );
    await db.query(
      `INSERT INTO ms_identity.usuario_rol (usu_id, rol_id) SELECT $1, rol_id FROM ms_identity.rol WHERE rol_nombre = $2`,
      [rows[0].usu_id, p.rol],
    );
  }
  await db.end();
  return Object.fromEntries(personas.map((p) => [p.rol, p.correo]));
}

/** Consulta de solo lectura a la base de pruebas (para verificar efectos en las tablas). */
export async function consultar(databaseUrl, sql, params = []) {
  const db = new Client({ connectionString: databaseUrl });
  await db.connect();
  try {
    return (await db.query(sql, params)).rows;
  } finally {
    await db.end();
  }
}

/**
 * RabbitMQ LOCAL para las pruebas del bus (docker compose --profile demo up -d).
 * Devuelve su URL con las colas del bus vaciadas, o null si no hay broker local.
 */
export async function prepararRabbitLocal() {
  const url = process.env.PRUEBAS_RABBITMQ_URL ?? "amqp://guest:guest@localhost:5672";
  if (!["localhost", "127.0.0.1"].includes(new URL(url).hostname))
    throw new Error("Las pruebas del bus solo corren contra un RabbitMQ local.");
  const amqp = require("amqplib");
  let conexion;
  try {
    conexion = await amqp.connect(url, { timeout: 2000 });
  } catch {
    return null;
  }
  conexion.on("error", () => {});
  try {
    // Un canal por cola: si la cola aún no existe, RabbitMQ cierra ese canal.
    for (const cola of ["ecuatravel.auditoria", "ecuatravel.auditoria.dlq"]) {
      const canal = await conexion.createChannel();
      canal.on("error", () => {});
      await canal.checkQueue(cola).then(() => canal.purgeQueue(cola)).catch(() => {});
      await canal.close().catch(() => {});
    }
  } finally {
    await conexion.close().catch(() => {});
  }
  return url;
}
