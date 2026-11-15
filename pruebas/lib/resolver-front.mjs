// Vite resuelve imports sin extensión ("./jwt"); Node no. Estos hooks añaden ".js" para
// poder importar las utilidades del frontend sin modificarlas.
const sinExtension = (e) => /^\.{1,2}\//.test(e) && !/\.[cm]?js$/.test(e);

/** Hook síncrono para module.registerHooks (Node 22.15+). */
export function resolverSinExtension(especificador, contexto, siguiente) {
  try {
    return siguiente(especificador, contexto);
  } catch (err) {
    if (err?.code === "ERR_MODULE_NOT_FOUND" && sinExtension(especificador)) return siguiente(`${especificador}.js`, contexto);
    throw err;
  }
}

/** Hook asíncrono para module.register (versiones anteriores de Node). */
export async function resolve(especificador, contexto, siguiente) {
  try {
    return await siguiente(especificador, contexto);
  } catch (err) {
    if (err?.code === "ERR_MODULE_NOT_FOUND" && sinExtension(especificador)) return siguiente(`${especificador}.js`, contexto);
    throw err;
  }
}
