import { referenciaDeSesion } from "./datos";
import type { Env, LeadMessage } from "./types";

/**
 * Entrada de candidatos a Syncro (contrato v1, ver docs/contrato-syncro.md).
 * Va de Worker a Worker por service binding (SYNCRO): no sale a internet y Syncro no expone
 * un endpoint público. El token compartido es una segunda llave por si el binding se cruza de entorno.
 */

export const RUTA_SYNCRO = "https://syncro.interno/interno/tecito/candidatos";

export interface CandidatoTecito {
  version: 1;
  idExterno: string;
  referencia: string;
  origen: "Tecito";
  creadoEn: string;
  empresa: { ruc: string; razonSocial: string };
  /** Trae teléfono, correo o los dos; nunca ninguno. */
  contacto: { nombre: string; telefono: string; correo: string; cargo: string };
  quePidio: {
    texto: string;
    equipo: string;
    magnitud: string;
    cantidad: string;
    rango: string;
    servicio: "laboratorio" | "en planta" | "";
    ciudad: string;
    plazo: string;
  };
  calificacion: "CALIFICA" | "FUERA DE ALCANCE";
  revisar: string | null;
  resumen: string[];
  preguntoPrecio: boolean;
  fueraDeHorario: boolean;
  duplicadoDe: string | null;
  atribucion: { canal: string; plataforma: string; campania: string; termino: string; gclid: string; urlEntrada: string; pagina: string };
}

export function construirCandidato(msg: LeadMessage): CandidatoTecito {
  const l = msg.lead;
  const o = msg.origen;
  const equipo = [l.cantidad, l.equipo].filter(Boolean).join(" ");
  const texto = [
    `Calibración de ${equipo || "equipos"}`,
    l.rango && `rango ${l.rango}`,
    l.servicio === "en planta" ? `en planta${l.ciudad ? ` (${l.ciudad})` : ""}` : l.servicio === "laboratorio" ? "en laboratorio" : l.ciudad && `en ${l.ciudad}`,
    l.plazo && `para ${l.plazo}`,
  ]
    .filter(Boolean)
    .join(", ");

  const resumen = (l.resumen ?? "")
    .split(/\n|•|(?:^|\s)- /)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 8);

  return {
    version: 1,
    idExterno: msg.sessionId,
    referencia: msg.referencia ?? referenciaDeSesion(msg.sessionId),
    origen: "Tecito",
    creadoEn: msg.timestamp,
    empresa: { ruc: l.ruc ?? "", razonSocial: l.empresa ?? "" },
    contacto: { nombre: l.nombre ?? "", telefono: l.telefono ?? "", correo: l.correo ?? "", cargo: l.cargo ?? "" },
    quePidio: {
      texto,
      equipo: l.equipo ?? "",
      magnitud: l.magnitud ?? "",
      cantidad: l.cantidad ?? "",
      rango: l.rango ?? "",
      servicio: l.servicio ?? "",
      ciudad: l.ciudad ?? "",
      plazo: l.plazo ?? "",
    },
    calificacion: l.calificacion === "CALIFICA" ? "CALIFICA" : "FUERA DE ALCANCE",
    revisar: msg.revisar ?? (l.calificacion === "CALIFICA" ? null : "Fuera del alcance acreditado: confirmar si se puede atender"),
    resumen,
    preguntoPrecio: Boolean(l.preguntoPrecio),
    fueraDeHorario: Boolean(msg.fueraDeHorario),
    duplicadoDe: msg.duplicadoDe ?? null,
    atribucion: {
      canal: o.canal,
      plataforma: o.plataforma ?? "",
      campania: o.utm_campaign ?? "",
      termino: o.utm_term ?? "",
      gclid: o.gclid ?? "",
      urlEntrada: o.url ?? "",
      pagina: o.pagina ?? "",
    },
  };
}

export class ErrorPermanente extends Error {}

/**
 * Manda el candidato. Devuelve el id de Syncro, o null si no hay Syncro conectado (fuera de producción).
 * 5xx o red caída: lanza Error y la cola reintenta. 4xx: ErrorPermanente (no se reintenta, se avisa).
 */
export async function enviarASyncro(env: Env, msg: LeadMessage): Promise<string | null> {
  if (!env.SYNCRO) {
    if (env.ENVIRONMENT === "production") throw new Error("Syncro no está conectado (falta el service binding SYNCRO)");
    console.warn("Syncro no conectado; se omite el alta del candidato en", env.ENVIRONMENT);
    return null;
  }
  const res = await env.SYNCRO.fetch(RUTA_SYNCRO, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${env.SYNCRO_INTAKE_TOKEN ?? ""}`,
      "idempotency-key": msg.sessionId,
    },
    body: JSON.stringify(construirCandidato(msg)),
  });
  const texto = await res.text();
  let data: { id?: string; error?: string } = {};
  try {
    data = JSON.parse(texto);
  } catch {
    /* respuesta no JSON */
  }
  if (res.status >= 500) throw new Error(`Syncro ${res.status}: ${data.error ?? texto.slice(0, 200)}`);
  if (!res.ok) throw new ErrorPermanente(`Syncro ${res.status}: ${data.error ?? texto.slice(0, 200)}`);
  if (!data.id) throw new Error(`Syncro respondió ${res.status} sin id`);
  return data.id;
}
