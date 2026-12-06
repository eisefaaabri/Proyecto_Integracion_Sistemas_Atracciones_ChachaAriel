// RabbitMQ 4.1+ (CloudAMQP rmq6) cierra el handshake si frame_max < 8192, y amqplib 0.10.4
// propone 4096 por defecto. Se fija en la URL salvo que ya venga indicado.
const FRAME_MAX_MINIMO = "8192";

export function urlRabbitMq(url: string): string {
  try {
    const u = new URL(url);
    if (!u.searchParams.has("frameMax"))
      u.searchParams.set("frameMax", FRAME_MAX_MINIMO);
    return u.toString();
  } catch {
    return url;
  }
}
