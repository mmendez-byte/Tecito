import demoHtml from "../widget/demo.html";
import widgetCss from "../widget/widget.css";
import widgetJs from "../widget/widget.js";
import { aplicarAlcance } from "./alcance";
import { chat, validarLead } from "./claude";
import { CRON_INFORME } from "./crons";
import { checkBudget, estimateCost, guardMessage, recordSpend } from "./guard";
import { datosParaCandidato, limpiarRuc, normalizarCorreo, normalizarTelefono, pedirDatosFaltantes, referenciaDeSesion } from "./datos";
import { cuandoLeEscriben, enHorario } from "./horario";
import { encolarLead } from "./lead";
import { buscarDuplicado, permitirCandidato, permitirMensaje, permitirSesion, visitante } from "./limites";
import { persona } from "./persona";
import { informeSemanal } from "./insights";
import { enviarAlerta } from "./mail";
import { consumirLeads } from "./queue";
import { cotejar, registrarConversacion } from "./registro";
import { createSession, loadSession, parseOrigen, saveSession, signSession, verifySession } from "./session";
import { verifyTurnstile } from "./turnstile";
import type { Env, Lead, LeadMessage, Session } from "./types";

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const cors = corsHeaders(env, request);

    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });

    try {
      switch (url.pathname) {
        case "/health":
          return json({ ok: true, env: env.ENVIRONMENT }, cors);
        case "/widget.js":
          return asset(widgetJs, "application/javascript; charset=utf-8", url, env);
        case "/demo":
          return asset(demoHtml.replace("./widget.js", "/widget.js"), "text/html; charset=utf-8", url, env);
        case "/widget.css":
          return asset(widgetCss, "text/css; charset=utf-8", url, env);
        case "/session":
          if (request.method !== "POST") return methodNotAllowed(cors);
          return handleSession(request, env, cors);
        case "/message":
          if (request.method !== "POST") return methodNotAllowed(cors);
          return handleMessage(request, env, ctx, cors);
        case "/whatsapp-click":
          if (request.method !== "POST") return methodNotAllowed(cors);
          return handleWhatsappClick(request, env, ctx, cors);
        default:
          return new Response("Not found", { status: 404, headers: cors });
      }
    } catch (e) {
      console.error(e);
      return json({ error: "internal" }, cors, 500);
    }
  },

  async queue(batch: MessageBatch<LeadMessage>, env: Env): Promise<void> {
    await consumirLeads(batch, env);
  },

  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    const tarea = controller.cron === CRON_INFORME ? informeSemanal(env) : cotejar(env);
    ctx.waitUntil(
      tarea.then(
        () => undefined,
        (e) => enviarAlerta(env, `Falló la tarea programada ${controller.cron}`, String(e)).catch(() => {}),
      ),
    );
  },
} satisfies ExportedHandler<Env, LeadMessage>;

// ---------- /session ----------

async function handleSession(request: Request, env: Env, cors: Headers): Promise<Response> {
  const body = (await request.json().catch(() => ({}))) as { url?: string; referrer?: string; pagina?: string; turnstile?: string };
  const ip = request.headers.get("cf-connecting-ip") ?? "";

  if (!(await verifyTurnstile(env, body.turnstile, ip))) {
    return json({ error: "turnstile" }, cors, 403);
  }

  const v = await visitante(env, ip);
  if (!(await permitirSesion(env, v))) {
    return json({ error: "limite", whatsapp: `https://wa.me/${env.WHATSAPP_NUMBER}` }, cors, 429);
  }

  const budget = await checkBudget(env);
  const killed = (await env.METRICS.get("killswitch")) === "1";
  const session = await createSession(env, parseOrigen(body));
  session.visitante = v;
  await saveSession(env, session);
  const token = await signSession(env, session.id);
  const p = persona(env);

  return json(
    {
      token,
      sessionId: session.id,
      enabled: budget.ok && !killed,
      // Solo para cuando el asistente no está disponible (presupuesto, killswitch, error): nunca queda sin salida.
      whatsapp: `https://wa.me/${env.WHATSAPP_NUMBER}`,
      linea: session.origen.linea,
      persona: { nombre: p.nombre, rol: p.rol, saludo: p.saludo, clave: p.clave },
      enHorario: enHorario(),
    },
    cors,
  );
}

// ---------- /message (SSE) ----------

async function handleMessage(request: Request, env: Env, ctx: ExecutionContext, cors: Headers): Promise<Response> {
  const body = (await request.json().catch(() => ({}))) as { token?: string; text?: string };
  const sessionId = body.token ? await verifySession(env, body.token) : null;
  if (!sessionId) return json({ error: "unauthorized" }, cors, 401);

  const session = await loadSession(env, sessionId);
  if (!session) return json({ error: "session_expired" }, cors, 410);

  const text = (body.text ?? "").toString();
  const dentroDelLimite = await permitirMensaje(env, session.visitante ?? (await visitante(env, request.headers.get("cf-connecting-ip") ?? "")), session);
  const guard = dentroDelLimite
    ? await guardMessage(env, session, text)
    : ({ ok: false, reason: "session_cap", message: "Esta conversación ya es muy larga para seguirla por aquí. Para continuar, puede escribirle a nuestra asesora comercial." } as const);

  const { readable, writable } = new TransformStream<Uint8Array>();
  const writer = writable.getWriter();
  const enc = new TextEncoder();
  const send = (event: string, data: unknown) => writer.write(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));

  const headers = new Headers(cors);
  headers.set("content-type", "text/event-stream; charset=utf-8");
  headers.set("cache-control", "no-cache");

  if (!guard.ok) {
    ctx.waitUntil(
      (async () => {
        await send("text", { delta: guard.message });
        if (guard.reason === "budget" || guard.reason === "killswitch" || guard.reason === "session_cap") {
          await send("handoff", { whatsapp: `https://wa.me/${env.WHATSAPP_NUMBER}`, text: "" });
        }
        await send("done", { reason: guard.reason });
        await writer.close();
      })(),
    );
    return new Response(readable, { headers });
  }

  session.messages.push({ role: "user", content: text.trim() });

  ctx.waitUntil(
    (async () => {
      try {
        const result = await chat(env, session.origen, session.messages, (delta) => {
          void send("text", { delta });
        });

        let cost = estimateCost(env.MODEL_CHAT, result.usage);
        session.tokensUsed += result.usage.input_tokens + result.usage.output_tokens;
        if (result.text) session.messages.push({ role: "assistant", content: result.text });

        if (result.lead && !session.lead) {
          cost += await procesarLead(env, session, result.lead, result.text, send);
        }

        session.costUsd += cost;
        await Promise.all([saveSession(env, session), recordSpend(env, cost), registrarConversacion(env, session)]);
        await send("done", { reason: "ok" });
      } catch (e) {
        console.error("chat falló", e);
        await send("error", { message: "No pude responder en este momento. Puede escribirle directamente a Jackeline por WhatsApp.", whatsapp: `https://wa.me/${env.WHATSAPP_NUMBER}` });
        await enviarAlerta(env, "Fallo en /message", String(e)).catch(() => {});
        // Queda registrada igual: si ya tenía ficha y no llegó a la cola, el cotejo diario la encuentra.
        await registrarConversacion(env, session);
      } finally {
        await writer.close().catch(() => {});
      }
    })(),
  );

  return new Response(readable, { headers });
}

// ---------- /whatsapp-click ----------

async function handleWhatsappClick(request: Request, env: Env, ctx: ExecutionContext, cors: Headers): Promise<Response> {
  const body = (await request.json().catch(() => ({}))) as { token?: string };
  const sessionId = body.token ? await verifySession(env, body.token) : null;
  if (!sessionId) return json({ error: "unauthorized" }, cors, 401);
  const session = await loadSession(env, sessionId);
  if (session) {
    session.whatsappClicked = true;
    ctx.waitUntil(Promise.all([saveSession(env, session), registrarConversacion(env, session)]));
  }
  return json({ ok: true }, cors);
}

// ---------- Registro del candidato ----------

type Enviar = (event: string, data: unknown) => Promise<void>;

/**
 * Decide qué hacer con la ficha que propuso el modelo. El modelo propone; esto decide:
 *  - aplicarAlcance fija la calificación según la lista acreditada;
 *  - el RUC y el dato de contacto (teléfono o correo, basta uno) tienen que ser válidos y haber salido de lo que escribió el visitante;
 *  - si falta algo, el asistente lo vuelve a pedir con un texto fijo y no se registra nada;
 *  - si está completo, se encola para Syncro, mail y planilla, y el visitante ve la referencia.
 * Devuelve el costo extra de la validación con Sonnet.
 */
export async function procesarLead(env: Env, session: Session, propuesto: Lead, textoModelo: string, send: Enviar): Promise<number> {
  let lead = aplicarAlcance(propuesto);
  let cost = 0;
  const conContacto = lead.calificacion === "CALIFICA" || (lead.calificacion === "FUERA DE ALCANCE" && Boolean(lead.ruc || lead.telefono || lead.correo));

  if (!conContacto) {
    session.lead = lead;
    await send("closed", { calificacion: lead.calificacion, motivo: lead.motivo });
    return 0;
  }

  const escrito = session.messages.filter((m) => m.role === "user").map((m) => m.content);
  const dicho = escrito.map((t) => t.replace(/\D/g, "")).join(" ");
  const dichoTexto = escrito.join(" ").toLowerCase();
  lead.ruc = limpiarRuc(lead.ruc ?? "");
  if (lead.ruc && !dicho.includes(lead.ruc)) lead.ruc = "";
  const tel = normalizarTelefono(lead.telefono ?? "") ?? "";
  lead.telefono = tel && dicho.includes(tel.replace(/\D/g, "").slice(-8)) ? tel : "";
  const correo = normalizarCorreo(lead.correo ?? "") ?? "";
  lead.correo = correo && dichoTexto.includes(correo) ? correo : "";
  lead.contacto = lead.telefono || lead.correo || "";

  const faltan = datosParaCandidato(lead);
  if (!faltan.ok) {
    session.datosRechazados = (session.datosRechazados ?? 0) + 1;
    const pedido = pedirDatosFaltantes(faltan);
    await send("text", { delta: (textoModelo ? "\n\n" : "") + pedido });
    agregarAlAsistente(session, pedido);
    return 0;
  }

  if (lead.calificacion === "CALIFICA") {
    try {
      const v = await validarLead(env, lead, session.messages);
      lead = aplicarAlcance(v.lead);
      cost += estimateCost(env.MODEL_VALIDATE, v.usage);
      session.tokensUsed += v.usage.input_tokens + v.usage.output_tokens;
    } catch (e) {
      console.error("validación falló, se usa la ficha del chat", e);
    }
  }

  session.lead = lead;
  const referencia = referenciaDeSesion(session.id);
  const duplicadoDe = await buscarDuplicado(env, lead.ruc!, lead.contacto, session.id);
  const permitido = session.visitante ? await permitirCandidato(env, session.visitante) : true;
  await encolarLead(env, session, lead, session.origen, {
    referencia,
    fueraDeHorario: !enHorario(),
    duplicadoDe,
    revisar: permitido ? null : "Varias solicitudes en el día desde la misma conexión: confirmar que es una consulta real",
  });
  session.leadEncolado = new Date().toISOString();

  const cuando = cuandoLeEscriben();
  const cierre = `Listo, registré su solicitud con la referencia ${referencia}. ${cuando}`;
  agregarAlAsistente(session, cierre);
  await send("registered", { referencia, mensaje: cierre, lead: publicLead(lead) });
  return cost;
}

function agregarAlAsistente(session: Session, texto: string): void {
  const ultimo = session.messages[session.messages.length - 1];
  if (ultimo?.role === "assistant") ultimo.content = ultimo.content ? `${ultimo.content}\n\n${texto}` : texto;
  else session.messages.push({ role: "assistant", content: texto });
}

// ---------- helpers ----------

function publicLead(l: Lead) {
  return { empresa: l.empresa, ruc: l.ruc ?? "", equipo: l.equipo, cantidad: l.cantidad, rango: l.rango ?? "", ciudad: l.ciudad, servicio: l.servicio ?? "", nombre: l.nombre, telefono: l.telefono ?? "", correo: l.correo ?? "" };
}

function corsHeaders(env: Env, request: Request): Headers {
  const h = new Headers();
  const origin = request.headers.get("origin") ?? "";
  const allowed = env.ALLOWED_ORIGIN.split(",").map((s) => s.trim());
  if (allowed.includes("*") || allowed.includes(origin)) {
    h.set("access-control-allow-origin", allowed.includes("*") ? "*" : origin);
  }
  h.set("access-control-allow-methods", "GET, POST, OPTIONS");
  h.set("access-control-allow-headers", "content-type");
  h.set("vary", "origin");
  return h;
}

function json(data: unknown, cors: Headers, status = 200): Response {
  const h = new Headers(cors);
  h.set("content-type", "application/json; charset=utf-8");
  return new Response(JSON.stringify(data), { status, headers: h });
}

function methodNotAllowed(cors: Headers): Response {
  return new Response("Method not allowed", { status: 405, headers: cors });
}

function asset(content: string, type: string, url: URL, env: Env): Response {
  // El widget necesita saber dónde está el Worker y el site key de Turnstile; se inyectan al servirlo.
  const body = content.replace(/__TECITO_BASE__/g, url.origin).replace(/__TECITO_TURNSTILE_SITEKEY__/g, env.TURNSTILE_SITEKEY ?? "");
  return new Response(body, {
    headers: {
      "content-type": type,
      "cache-control": "public, max-age=300",
      "access-control-allow-origin": "*",
    },
  });
}
