/**
 * Validación determinística de los datos de contacto. El modelo propone lo que entendió;
 * esto decide si alcanza para crear un candidato en Syncro.
 * Regla (Matías, 18/12, sobre el cambio que propuso Gómez): el candidato se crea con RUC válido
 * y un solo dato de contacto, teléfono o correo, el que el visitante prefiera.
 */

const PESOS_RUC = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];

/** RUC peruano: 11 dígitos, prefijo de contribuyente conocido y dígito verificador de SUNAT. */
export function rucValido(entrada: string): boolean {
  const ruc = (entrada ?? "").replace(/\D/g, "");
  if (ruc.length !== 11) return false;
  if (!["10", "15", "16", "17", "20"].includes(ruc.slice(0, 2))) return false;
  const suma = PESOS_RUC.reduce((acc, p, i) => acc + p * Number(ruc[i]), 0);
  let dv = 11 - (suma % 11);
  if (dv === 10) dv = 0;
  if (dv === 11) dv = 1;
  return dv === Number(ruc[10]);
}

export function limpiarRuc(entrada: string): string {
  return (entrada ?? "").replace(/\D/g, "");
}

/**
 * Lleva un teléfono a formato E.164 (+51987654321).
 * - Con «+» o «00» adelante: se respeta el código de país (8 a 15 dígitos en total).
 * - Celular peruano de 9 dígitos que empieza con 9: se le agrega +51 (el asistente lo confirma con el visitante).
 * - 51 + celular peruano sin «+»: se acepta.
 * Cualquier otra cosa devuelve null y el asistente vuelve a pedirlo.
 */
export function normalizarTelefono(entrada: string): string | null {
  const t = (entrada ?? "").trim();
  if (!t) return null;
  const conPrefijo = /^(\+|00)/.test(t);
  const d = t.replace(/\D/g, "").replace(/^00/, "");
  if (conPrefijo) {
    if (d.length < 8 || d.length > 15 || d.startsWith("0")) return null;
    if (d.startsWith("51") && !/^519\d{8}$/.test(d)) return null; // Perú: celulares (9 dígitos, empiezan con 9)
    return `+${d}`;
  }
  if (/^9\d{8}$/.test(d)) return `+51${d}`;
  if (/^519\d{8}$/.test(d)) return `+${d}`;
  return null;
}

/** Correo en minúsculas si tiene forma de correo; si no, null. */
export function normalizarCorreo(entrada: string): string | null {
  const t = (entrada ?? "").trim().toLowerCase();
  return /^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(t) ? t : null;
}

export interface Faltantes {
  ok: boolean;
  faltan: ("ruc" | "contacto" | "equipo" | "nombre")[];
}

/** Qué falta para poder crear el candidato: alcanza con un teléfono o un correo. */
export function datosParaCandidato(l: { ruc?: string; telefono?: string; correo?: string; equipo?: string; nombre?: string }): Faltantes {
  const faltan: Faltantes["faltan"] = [];
  if (!l.equipo?.trim()) faltan.push("equipo");
  if (!l.nombre?.trim()) faltan.push("nombre");
  if (!normalizarTelefono(l.telefono ?? "") && !normalizarCorreo(l.correo ?? "")) faltan.push("contacto");
  if (!rucValido(l.ruc ?? "")) faltan.push("ruc");
  return { ok: faltan.length === 0, faltan };
}

/** Texto fijo (de usted) que el asistente manda cuando faltan datos o vinieron mal. */
export function pedirDatosFaltantes(f: Faltantes): string {
  const partes: string[] = [];
  if (f.faltan.includes("equipo")) partes.push("qué equipo necesita calibrar");
  if (f.faltan.includes("nombre")) partes.push("su nombre");
  if (f.faltan.includes("contacto")) partes.push("un número de teléfono o un correo electrónico para comunicarnos con usted");
  if (f.faltan.includes("ruc")) partes.push("el RUC de su empresa (11 dígitos)");
  const lista = partes.length > 1 ? `${partes.slice(0, -1).join(", ")} y ${partes[partes.length - 1]}` : partes[0];
  return `Para registrar su solicitud necesito ${lista}. ¿Me lo indica, por favor?`;
}

/** Referencia corta que ve el visitante y que Syncro guarda junto al candidato. */
export function referenciaDeSesion(sessionId: string): string {
  return `TC-${sessionId.replace(/-/g, "").slice(0, 6).toUpperCase()}`;
}
