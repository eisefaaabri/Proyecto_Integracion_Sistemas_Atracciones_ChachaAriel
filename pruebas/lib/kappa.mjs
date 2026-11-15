// Coeficiente Kappa de Cohen: concordancia entre el resultado esperado (oráculo de la
// prueba) y el observado (sistema), descontando la concordancia que se daría por azar.
//   κ = (Po − Pe) / (1 − Pe)
// Po: proporción de casos en que coinciden; Pe: concordancia esperada por azar.

export function kappaCohen(pares) {
  const n = pares.length;
  if (!n) return null;
  const categorias = [...new Set(pares.flatMap((p) => [p.esperado, p.observado]))].sort();
  const matriz = Object.fromEntries(
    categorias.map((e) => [e, Object.fromEntries(categorias.map((o) => [o, 0]))]),
  );
  for (const p of pares) matriz[p.esperado][p.observado] += 1;

  const po = categorias.reduce((s, c) => s + matriz[c][c], 0) / n;
  const pe = categorias.reduce((s, c) => {
    const fila = categorias.reduce((t, o) => t + matriz[c][o], 0) / n;
    const columna = categorias.reduce((t, e) => t + matriz[e][c], 0) / n;
    return s + fila * columna;
  }, 0);
  // Si todo cae en una sola categoría, Pe = 1 y la fórmula no está definida.
  const kappa = pe === 1 ? (po === 1 ? 1 : 0) : (po - pe) / (1 - pe);
  return { n, categorias, matriz, po, pe, kappa, interpretacion: landisKoch(kappa) };
}

/** Escala de Landis y Koch (1977). */
export function landisKoch(k) {
  if (k < 0) return "Pobre (peor que el azar)";
  if (k <= 0.2) return "Leve";
  if (k <= 0.4) return "Aceptable";
  if (k <= 0.6) return "Moderada";
  if (k <= 0.8) return "Considerable";
  return "Casi perfecta";
}
