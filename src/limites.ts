import type { Env, Session } from "./types";

/**
 * Límites por visitante, además de Turnstile, el WAF y el presupuesto.
 * El visitante se identifica por un hash de su IP con sal secreta (la IP no se guarda).
 * Los contadores viven en KV un día. KV no es atómico: con este volumen alcanza para frenar
 * a quien insiste; el tope duro de gasto lo siguen poniendo el presupuesto y la Console.
 */

const DIA = 60 * 60 * 24;

export interface Topes {
  sesionesPorDia: number;
  mensajesPorDia: number;
  mensajesPorSesion: number;
  candidatosPorDia: number;
}

export function topes(env: Env): Topes {
  const n = (v: string | undefined, d: number) => (Number(v) > 0 ? Number(v) : d);
  return {
    sesionesPorDia: n(env.LIMITE_SESIONES_DIA, 6),
    mensajesPorDia: n(env.LIMITE_MENSAJES_DIA, 80),
    mensajesPorSesion: n(env.LIMITE_MENSAJES_SESION, 40),
    candidatosPorDia: n(env.LIMITE_CANDIDATOS_DIA, 3),
  };
}

export async function visitante(env: Env, ip: string): Promise<string> {
  const data = new TextEncoder().encode(`${env.SESSION_SIGNING_KEY ?? ""}|${ip || "sin-ip"}`);
  const h = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(h).slice(0, 12), (b) => b.toString(16).padStart(2, "0")).join("");
}

const hoy = () => new Date().toISOString().slice(0, 10);

async function sumar(env: Env, clave: string, tope: number): Promise<boolean> {
  const actual = Number((await env.METRICS.get(clave)) ?? 0);
  if (actual >= tope) return false;
  await env.METRICS.put(clave, String(actual + 1), { expirationTtl: DIA * 2 });
  return true;
}

/** Cuenta una sesión nueva del visitante. false = ya abrió demasiadas hoy. */
export async function permitirSesion(env: Env, v: string): Promise<boolean> {
  return sumar(env, `lim:ses:${hoy()}:${v}`, topes(env).sesionesPorDia);
}

/** Cuenta un mensaje. false = superó el tope del día o de la conversación. */
export async function permitirMensaje(env: Env, v: string, session: Session): Promise<boolean> {
  const t = topes(env);
  if (session.messages.filter((m) => m.role === "user").length >= t.mensajesPorSesion) return false;
  return sumar(env, `lim:msg:${hoy()}:${v}`, t.mensajesPorDia);
}

/** Cuenta un candidato nuevo desde este visitante. false = ya dejó demasiados hoy (se registra para revisión, no en Syncro). */
export async function permitirCandidato(env: Env, v: string): Promise<boolean> {
  return sumar(env, `lim:cand:${hoy()}:${v}`, topes(env).candidatosPorDia);
}

/**
 * Deduplicación: el mismo RUC con el mismo dato de contacto (teléfono o correo) en las últimas 72 h es la misma consulta.
 * Devuelve la sesión anterior si existe; Syncro la usa para sumar la consulta al candidato abierto.
 */
export async function buscarDuplicado(env: Env, ruc: string, contacto: string, sessionId: string): Promise<string | null> {
  const clave = `dedup:${ruc}:${contacto.includes("@") ? contacto.toLowerCase() : contacto.replace(/\D/g, "")}`;
  const previa = await env.METRICS.get(clave);
  await env.METRICS.put(clave, previa ?? sessionId, { expirationTtl: DIA * 3 });
  return previa && previa !== sessionId ? previa : null;
}
