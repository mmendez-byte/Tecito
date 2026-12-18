/* Tecito — widget flotante para testcontrol.com.pe
 * Se instala con un solo <script src="https://tecito.digitalcompi.com/widget.js" defer></script>
 * (en Elementor: widget HTML en el footer global). No depende de WordPress ni de jQuery.
 */
(function () {
  "use strict";

  const BASE = "__TECITO_BASE__";
  const TURNSTILE_SITEKEY = "__TECITO_TURNSTILE_SITEKEY__";
  const STORAGE_KEY = "tecito.session";
  const ENTRADA_KEY = "tecito.entrada";
  const ENTRADA_TTL = 30 * 24 * 3600e3; // 30 días: un clic de anuncio cuenta si vuelve dentro de ese plazo
  const PARAMS_CAMPANIA = ["gclid", "gbraid", "wbraid", "msclkid", "fbclid", "li_fat_id", "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"];
  const MAX_HISTORIAL = 60;
  const AVATAR = BASE + "/avatar.svg"; // reemplazar por el personaje Tecito cuando esté el SVG

  // La conversación arranca como la charla de una persona: sin botones de opciones ni pasos.
  const LINEAS = {
    electrica: "sus equipos eléctricos",
    presion: "sus equipos de presión",
    temperatura: "sus equipos de temperatura",
    masa: "sus balanzas y pesas",
    longitud: "sus instrumentos de longitud",
  };

  // ---------- Estado ----------
  let state = { token: null, sessionId: null, enabled: true, whatsapp: null, linea: "", persona: null, limite: false };
  let sessionExp = 0;
  let historial = []; // lo que se ve en la ventana, para seguir la conversación en otra página del sitio
  let busy = false;
  let started = false;

  // ---------- Entrada al sitio ----------
  // Se guarda al cargar cualquier página, antes de abrir el chat: el gclid y los utm vienen solo en la
  // primera URL, y el visitante puede navegar varias páginas antes de escribir. Gana la última entrada
  // que no fue directa (anuncio, buscador u otro sitio); la navegación interna no la pisa.
  const entrada = guardarEntrada();

  function guardarEntrada() {
    const actual = { url: location.href, referrer: document.referrer, ts: Date.now() };
    try {
      const params = new URLSearchParams(location.search);
      const conCampania = PARAMS_CAMPANIA.some((k) => params.has(k));
      let externo = false;
      try { externo = !!document.referrer && sinWww(new URL(document.referrer).hostname) !== sinWww(location.hostname); } catch (_) {}
      const previa = safeJson(localStorage.getItem(ENTRADA_KEY));
      const vigente = previa && previa.ts > Date.now() - ENTRADA_TTL;
      if (conCampania || externo || !vigente) {
        const nueva = { url: location.href, referrer: externo ? document.referrer : "", ts: Date.now() };
        localStorage.setItem(ENTRADA_KEY, JSON.stringify(nueva));
        return nueva;
      }
      return previa;
    } catch (_) {
      return actual;
    }
  }
  function sinWww(h) { return h.replace(/^www\./, ""); }

  // ---------- CSS ----------
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = BASE + "/widget.css";
  document.head.appendChild(link);

  // ---------- DOM ----------
  const root = document.createElement("div");
  root.id = "tecito-root";
  root.innerHTML = `
    <button class="tc-bubble" type="button" aria-label="Abrir el asistente de Test & Control">
      ${avatar()}
      <span class="tc-bubble-label">¿Le ayudamos con una calibración?</span>
    </button>
    <div class="tc-window" role="dialog" aria-label="Tecito, asistente de Test & Control" aria-modal="true">
      <div class="tc-header">
        ${avatar()}
        <div>
          <div class="tc-title">Tecito</div>
          <div class="tc-subtitle">Asistente de Test &amp; Control</div>
        </div>
        <button class="tc-close" type="button" aria-label="Cerrar">×</button>
      </div>
      <div class="tc-body"></div>
      <div class="tc-turnstile" hidden></div>
      <form class="tc-input">
        <textarea rows="1" placeholder="Escriba su consulta…" aria-label="Su mensaje" maxlength="2000"></textarea>
        <button class="tc-send" type="submit">Enviar</button>
      </form>
      <div class="tc-footer">Calibración acreditada · Lima, Perú</div>
    </div>`;
  document.body.appendChild(root);

  const bubble = root.querySelector(".tc-bubble");
  const win = root.querySelector(".tc-window");
  const body = root.querySelector(".tc-body");
  const form = root.querySelector(".tc-input");
  const textarea = form.querySelector("textarea");
  const sendBtn = form.querySelector(".tc-send");
  const tsBox = root.querySelector(".tc-turnstile");

  bubble.addEventListener("click", open);
  // Si el visitante ya conversó (en esta página o en otra del sitio), la burbuja invita a retomar.
  (function () {
    const saved = safeJson(localStorage.getItem(STORAGE_KEY));
    if (saved && saved.exp > Date.now()) actualizarBurbuja(saved.historial, saved.state && saved.state.persona);
  })();
  root.querySelector(".tc-close").addEventListener("click", close);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && root.classList.contains("tc-open")) close(); });
  form.addEventListener("submit", (e) => { e.preventDefault(); submit(); });
  textarea.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submit(); } });
  textarea.addEventListener("input", () => { textarea.style.height = "auto"; textarea.style.height = Math.min(textarea.scrollHeight, 120) + "px"; });

  // ---------- Apertura / sesión ----------
  async function open() {
    root.classList.add("tc-open");
    if (!started) {
      started = true;
      await ensureSession();
      aplicarPersona();
      if (historial.length) renderHistorial(); else renderIntro();
    }
    textarea.focus();
  }
  function close() { root.classList.remove("tc-open"); actualizarBurbuja(historial, state.persona); }

  function actualizarBurbuja(h, p) {
    const sigue = Array.isArray(h) && h.some((x) => x.role === "user") && !h.some((x) => x.registered);
    const nombre = p && p.nombre ? p.nombre : "el asistente";
    root.classList.toggle("tc-cont", sigue);
    bubble.querySelector(".tc-bubble-label").textContent = sigue ? "Seguir con " + nombre : "¿Le ayudamos con una calibración?";
    bubble.setAttribute("aria-label", sigue ? "Seguir la conversación con " + nombre + ", queda donde la dejó" : "Abrir el asistente de Test & Control");
  }

  // El nombre y el rol vienen del Worker (variable PERSONA). Siempre dice que es un asistente virtual.
  function aplicarPersona() {
    const p = state.persona; if (!p) return;
    root.querySelector(".tc-title").textContent = p.nombre;
    root.querySelector(".tc-subtitle").textContent = p.rol.charAt(0).toUpperCase() + p.rol.slice(1);
    win.setAttribute("aria-label", p.nombre + ", " + p.rol);
  }

  async function ensureSession() {
    const saved = safeJson(localStorage.getItem(STORAGE_KEY));
    if (saved && saved.token && saved.exp > Date.now()) {
      state = saved.state; sessionExp = saved.exp; historial = Array.isArray(saved.historial) ? saved.historial : [];
      return;
    }

    const turnstile = await getTurnstileToken();
    const res = await fetch(BASE + "/session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: entrada.url, referrer: entrada.referrer, pagina: location.href, turnstile }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      state.enabled = false; state.limite = res.status === 429; if (err.whatsapp) state.whatsapp = err.whatsapp;
      return;
    }
    const data = await res.json();
    state = { token: data.token, sessionId: data.sessionId, enabled: data.enabled, whatsapp: data.whatsapp, linea: data.linea || "", persona: data.persona || null, limite: false };
    sessionExp = Date.now() + 5 * 3600e3;
    historial = [];
    guardarSesion();
  }

  function guardarSesion() {
    if (historial.length > MAX_HISTORIAL) historial = historial.slice(-MAX_HISTORIAL);
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ token: state.token, exp: sessionExp, state, historial })); } catch (_) {}
  }
  function recordar(item) { historial.push(item); guardarSesion(); }

  function getTurnstileToken() {
    if (!TURNSTILE_SITEKEY || TURNSTILE_SITEKEY.startsWith("__")) return Promise.resolve("");
    return new Promise((resolve) => {
      const done = (t) => { tsBox.hidden = true; resolve(t); };
      const render = () => {
        tsBox.hidden = false;
        window.turnstile.render(tsBox, { sitekey: TURNSTILE_SITEKEY, size: "flexible", callback: done, "error-callback": () => done("") });
      };
      if (window.turnstile) return render();
      const s = document.createElement("script");
      s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      s.onload = render; s.onerror = () => done("");
      document.head.appendChild(s);
    });
  }

  // ---------- Render ----------
  function renderIntro() {
    if (!state.enabled) {
      const intro = document.createElement("div");
      intro.className = "tc-intro";
      intro.innerHTML = state.limite
        ? `<p>Hoy ya recibimos muchas consultas desde esta conexión. Para continuar, puede escribirle directamente a nuestra asesora comercial.</p>`
        : `<p>En este momento el asistente no está disponible. Puede escribirle directamente a nuestra asesora comercial.</p>`;
      intro.appendChild(waButton(state.whatsapp, ""));
      form.hidden = true;
      body.appendChild(intro);
      return;
    }
    // El saludo queda en el historial para que se vea igual al volver o al cambiar de página.
    const texto = saludo();
    addMsg("bot", texto);
    recordar({ role: "bot", text: texto });
  }

  function saludo() {
    const h = new Date().getHours();
    const hola = h < 12 ? "Buenos días" : h < 19 ? "Buenas tardes" : "Buenas noches";
    const base = state.persona ? state.persona.saludo : "soy el asistente virtual de Test & Control. ¿Con quién tengo el gusto?";
    const linea = LINEAS[state.linea] ? `Con gusto le ayudo con la calibración de ${LINEAS[state.linea]}. ` : "";
    return `${hola}, ${base.replace(/¿Con quién tengo el gusto\?$/, linea + "¿Con quién tengo el gusto?")}`;
  }

  function renderHistorial() {
    historial.forEach((h) => {
      if (h.handoff) renderHandoff(h.handoff, true);
      else if (h.registered) renderRegistrado(h.registered, true);
      else addMsg(h.role, h.text);
    });
  }

  function addMsg(role, text) {
    const d = document.createElement("div");
    d.className = "tc-msg " + (role === "user" ? "tc-user" : "tc-bot");
    d.textContent = text;
    body.appendChild(d); scroll();
    return d;
  }

  function waButton(href, text) {
    const a = document.createElement("a");
    a.className = "tc-wa"; a.href = href; a.target = "_blank"; a.rel = "noopener";
    a.textContent = "Continuar por WhatsApp";
    a.addEventListener("click", () => {
      if (state.token) fetch(BASE + "/whatsapp-click", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: state.token }), keepalive: true }).catch(() => {});
      if (window.gtag) window.gtag("event", "tecito_whatsapp_click");
    });
    return a;
  }

  function renderHandoff(data, restaurado) {
    const box = document.createElement("div");
    box.className = "tc-handoff";
    box.innerHTML = `<div class="tc-handoff-title">Le comunico con Jackeline</div>`;
    if (data.text) {
      const t = document.createElement("div"); t.className = "tc-handoff-text"; t.textContent = data.text; box.appendChild(t);
    }
    box.appendChild(waButton(data.whatsapp, data.text));
    body.appendChild(box); scroll();
    if (!restaurado && window.gtag && data.lead) window.gtag("event", "tecito_lead_calificado");
  }

  // Cierre cuando la solicitud quedó registrada: referencia, lo que pidió y cuándo le escriben. Sin WhatsApp.
  function renderRegistrado(data, restaurado) {
    const box = document.createElement("div");
    box.className = "tc-registered";
    const l = data.lead || {};
    const filas = [
      ["Referencia", data.referencia],
      ["Empresa", [l.empresa, l.ruc && "RUC " + l.ruc].filter(Boolean).join(" · ")],
      ["Equipo", [l.cantidad, l.equipo, l.rango && "(" + l.rango + ")"].filter(Boolean).join(" ")],
      ["Servicio", [l.servicio, l.ciudad].filter(Boolean).join(", ")],
      ["Contacto", [l.nombre, l.telefono, l.correo].filter(Boolean).join(" · ")],
    ].filter((f) => f[1]);
    const t = document.createElement("div"); t.className = "tc-registered-title"; t.textContent = "Solicitud registrada"; box.appendChild(t);
    const dl = document.createElement("dl");
    filas.forEach(([k, v]) => { const dt = document.createElement("dt"); dt.textContent = k; const dd = document.createElement("dd"); dd.textContent = v; dl.appendChild(dt); dl.appendChild(dd); });
    box.appendChild(dl);
    const m = document.createElement("p"); m.textContent = data.mensaje; box.appendChild(m);
    const otra = document.createElement("button"); otra.type = "button"; otra.className = "tc-shortcut"; otra.textContent = "Hacer otra consulta";
    otra.addEventListener("click", () => { localStorage.removeItem(STORAGE_KEY); historial = []; state.token = null; body.innerHTML = ""; started = false; form.hidden = false; actualizarBurbuja([], state.persona); open(); });
    box.appendChild(otra);
    body.appendChild(box); form.hidden = true; scroll();
    if (!restaurado && window.gtag) window.gtag("event", "tecito_solicitud_registrada");
  }

  function scroll() { body.scrollTop = body.scrollHeight; }

  // ---------- Envío ----------
  function submit() {
    const t = textarea.value.trim();
    if (!t || busy) return;
    textarea.value = ""; textarea.style.height = "auto";
    send(t);
  }

  async function send(text) {
    if (busy || !state.token) return;
    busy = true; sendBtn.disabled = true;
    addMsg("user", text);
    recordar({ role: "user", text });
    const typing = document.createElement("div"); typing.className = "tc-typing"; typing.textContent = (state.persona ? state.persona.nombre : "El asistente") + " está escribiendo…"; body.appendChild(typing); scroll();

    let bot = null;
    // Guarda el texto de Tecito antes de lo que venga después (el handoff), para restaurarlo en el mismo orden.
    const cerrarBot = () => { if (bot && bot.textContent) recordar({ role: "bot", text: bot.textContent }); bot = null; };
    try {
      const res = await fetch(BASE + "/message", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: state.token, text }),
      });
      if (res.status === 401 || res.status === 410) { localStorage.removeItem(STORAGE_KEY); historial = []; started = false; typing.remove(); addMsg("bot", "La sesión venció. Vuelva a abrir el asistente."); return; }
      if (!res.ok || !res.body) throw new Error("http " + res.status);

      const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = "";
      while (true) {
        const { done, value } = await reader.read(); if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf("\n\n")) !== -1) {
          const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
          const ev = (chunk.match(/^event: (.*)$/m) || [])[1];
          const data = safeJson((chunk.match(/^data: (.*)$/m) || [])[1]);
          if (!ev || !data) continue;
          if (ev === "text") { typing.remove(); if (!bot) bot = addMsg("bot", ""); bot.textContent += data.delta; scroll(); }
          else if (ev === "handoff") { typing.remove(); cerrarBot(); renderHandoff(data); recordar({ handoff: data }); }
          else if (ev === "registered") { typing.remove(); cerrarBot(); renderRegistrado(data); recordar({ registered: data }); }
          else if (ev === "error") { typing.remove(); addMsg("bot", data.message); if (data.whatsapp) body.appendChild(waButton(data.whatsapp, "")); }
        }
      }
    } catch (e) {
      typing.remove();
      addMsg("bot", "No pude responder en este momento. Puede escribirle directamente a nuestra asesora comercial.");
      if (state.whatsapp) body.appendChild(waButton(state.whatsapp, ""));
    } finally {
      cerrarBot();
      busy = false; sendBtn.disabled = false; textarea.focus();
    }
  }

  // ---------- util ----------
  function safeJson(s) { try { return s ? JSON.parse(s) : null; } catch (_) { return null; } }
  function avatar() {
    // Placeholder hasta tener el SVG de Tecito: una gota con una "T".
    return `<svg viewBox="0 0 40 40" aria-hidden="true"><circle cx="20" cy="20" r="20" fill="#fff"/><text x="20" y="26" text-anchor="middle" font-size="18" font-weight="700" fill="#0b3c6e" font-family="system-ui">T</text></svg>`;
  }
})();
