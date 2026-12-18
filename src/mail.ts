import { EmailMessage } from "cloudflare:email";
import type { Env, LeadMessage } from "./types";

/**
 * Aviso por mail cuando un lead califica (y a Matías cuando algo falla).
 * Usa el binding send_email de Cloudflare; el remitente tiene que estar
 * verificado en la cuenta (ver README, "Correo").
 */
export async function enviarAvisoLead(env: Env, msg: LeadMessage): Promise<void> {
  const l = msg.lead;
  const asunto = `${msg.revisar ? "[A revisar] " : ""}Nueva solicitud desde el sitio | ${l.empresa || l.ruc || "sin empresa"} | ${l.equipo}${msg.referencia ? ` | ${msg.referencia}` : ""}`;
  const cuerpo = [
    `Solicitud registrada por Tecito (${env.ENVIRONMENT})`,
    ``,
    `Fecha: ${msg.timestamp}`,
    `Nombre: ${l.nombre}`,
    `Empresa: ${l.empresa}`,
    `RUC: ${l.ruc ?? ""}`,
    ...(l.telefono ? [`Teléfono: ${l.telefono}`] : []),
    ...(l.correo ? [`Correo: ${l.correo}`] : []),
    ...(l.cargo ? [`Cargo: ${l.cargo}`] : []),
    `Equipo: ${l.equipo}`,
    `Magnitud: ${l.magnitud}`,
    `Cantidad: ${l.cantidad}`,
    ...(l.rango ? [`Rango: ${l.rango}`] : []),
    ...(l.servicio ? [`Servicio: ${l.servicio}`] : []),
    `Ciudad: ${l.ciudad}`,
    `Plazo: ${l.plazo}`,
    `Tipo de cliente: ${l.tipoCliente}`,
    `Calificación: ${l.calificacion}${l.motivo ? ` (${l.motivo})` : ""}`,
    ``,
    `Resumen:`,
    l.resumen,
    ...(l.preguntoPrecio ? [``, `Preguntó por el precio.`] : []),
    ...(msg.fueraDeHorario ? [`Llegó fuera del horario de atención.`] : []),
    ...(msg.duplicadoDe ? [`Mismo RUC y mismo teléfono o correo que otra solicitud de los últimos 3 días (sesión ${msg.duplicadoDe}).`] : []),
    ...(msg.revisar ? [`A revisar: ${msg.revisar}`] : []),
    ``,
    `Origen: ${msg.origen.canal}${msg.origen.plataforma ? ` (${msg.origen.plataforma})` : ""}${msg.origen.utm_campaign ? ` · campaña ${msg.origen.utm_campaign}` : ""}${msg.origen.linea ? ` · línea ${msg.origen.linea}` : ""}`,
    ...(msg.origen.utm_term ? [`Búsqueda: ${msg.origen.utm_term}`] : []),
    `Página de entrada: ${msg.origen.url}`,
    ...(msg.origen.pagina && msg.origen.pagina !== msg.origen.url ? [`Abrió el chat en: ${msg.origen.pagina}`] : []),
    `GCLID: ${msg.origen.gclid || "—"}`,
    ...(msg.referencia ? [``, `Referencia que vio el visitante: ${msg.referencia}`] : []),
  ].join("\n");

  await enviar(env, asunto, cuerpo);
}

export async function enviarAlerta(env: Env, asunto: string, cuerpo: string): Promise<void> {
  const to = env.MAIL_TO.split(",").map((s) => s.trim());
  // Las alertas van solo al primero (Matías) para no hacer ruido al cliente.
  await enviar({ ...env, MAIL_TO: to[0] }, `[Tecito ${env.ENVIRONMENT}] ${asunto}`, cuerpo);
}

async function enviar(env: Env, asunto: string, cuerpo: string): Promise<void> {
  const destinatarios = env.MAIL_TO.split(",").map((s) => s.trim()).filter(Boolean);
  const raw = [
    `From: Tecito <${env.MAIL_FROM}>`,
    `To: ${destinatarios.join(", ")}`,
    `Subject: =?UTF-8?B?${btoa(unescape(encodeURIComponent(asunto)))}?=`,
    `MIME-Version: 1.0`,
    `Content-Type: text/plain; charset=UTF-8`,
    `Content-Transfer-Encoding: 8bit`,
    `Message-ID: <${crypto.randomUUID()}@digitalcompi.com>`,
    `Date: ${new Date().toUTCString()}`,
    ``,
    cuerpo,
  ].join("\r\n");

  for (const to of destinatarios) {
    await env.MAIL.send(new EmailMessage(env.MAIL_FROM, to, raw));
  }
}
