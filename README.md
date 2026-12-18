# Tecito

Asistente de chat flotante para el sitio de Test & Control (www.testcontrol.com.pe). Es la vía de cotización del sitio: responde con la base de conocimiento del laboratorio, arma la solicitud una pregunta por vez, la califica contra el alcance acreditado y, con RUC válido y un teléfono o un correo, crea el candidato en Syncro con origen «Tecito». Además avisa por correo y escribe la planilla de seguimiento. El WhatsApp queda solo como salida de emergencia (presupuesto agotado, kill switch, límite alcanzado).

Corre como un Worker de Cloudflare. WordPress solo carga un `<script>`. El proyecto y las decisiones de diseño están en Linear: proyecto **Tecito — asistente calificador del sitio** (equipo TES) y su documento **Decisiones de diseño**.

## Cómo está armado

```
src/index.ts      router: /session, /message (SSE), /whatsapp-click, /widget.js, /widget.css, /demo, /health
src/session.ts    sesiones en KV (24 h), token HMAC, origen del visitante (gclid/gbraid/wbraid, utm con término, linea, referrer, página)
src/turnstile.ts  verificación del token de Turnstile al abrir sesión
src/guard.ts      filtro previo al modelo, tope por sesión, presupuesto diario/mensual, kill switch, costos
src/claude.ts     Haiku con prompt cacheado + herramienta registrar_lead; Sonnet valida los que califican
src/alcance.ts    chequeo determinístico contra knowledge/alcance.json
src/datos.ts      RUC (dígito verificador SUNAT), teléfono a E.164, correo, datos que faltan, referencia TC-XXXXXX
src/limites.ts    límites por visitante y por día (sesiones, mensajes, candidatos); deduplicación por RUC + teléfono o correo
src/horario.ts    horario comercial de Lima y el texto de cuándo le escriben
src/persona.ts    nombre y presentación del asistente (variable PERSONA)
src/syncro.ts     alta del candidato en Syncro por service binding (docs/contrato-syncro.md)
src/lead.ts       texto y link de WhatsApp (salida de emergencia); encola el lead
src/queue.ts      consumidor: Syncro → mail → Apps Script (planilla); cada paso se marca en D1 para no duplicar; reintentos; dead letter
src/mail.ts       aviso por correo (binding send_email de Cloudflare)
src/registro.ts   registro durable de cada conversación en D1; cotejo diario de leads sin entregar
src/insights.ts   informe semanal para campañas: números de D1 + lectura de Sonnet, por mail a Matías
src/crons.ts      horarios del cotejo y del informe (los mismos que triggers.crons en wrangler.jsonc)
migrations/       esquema de D1 (lo aplica el deploy)
knowledge/        tecito-conocimiento.md (system prompt) y alcance.json (lista de equipos)
widget/           widget.js, widget.css, demo.html
scripts/          apps-script.gs (referencia para la planilla), setup-env.sh (KV y colas)
```

Flujo de un mensaje: al cargar cualquier página, el widget guarda la entrada al sitio (la URL con gclid y utm, y el referrer) para no perderla si el visitante navega antes de abrir el chat → el widget abre sesión (`/session`, con Turnstile, con la entrada y la página actual) → recibe un token → manda cada mensaje a `/message` → el Worker pasa el guard, llama a Haiku en streaming y reenvía el texto por SSE → si el modelo llama a `registrar_lead`, el Worker aplica el alcance, valida con Sonnet si califica, encola el lead y manda el evento `handoff` con el link de WhatsApp → el consumidor de la cola manda el mail y escribe la planilla. Cada conversación queda además en D1 (tabla `conversaciones`). La conversación sigue al visitante entre páginas del sitio: el widget la guarda en el navegador junto con el token (5 h).

## Entornos

| | staging | production |
|---|---|---|
| Worker | `tecito-staging` | `tecito` |
| Despliega con | push a `main` | tag `v*` (`git tag v1.0.0 && git push --tags`) |
| URL | `*.workers.dev` | `tecito.digitalcompi.com` (custom domain) |
| Presupuesto Worker | USD 5/mes, 1/día | USD 15/mes, 2/día |
| Origen permitido | cualquiera | `https://testcontrol.com.pe` (y `www.`, que redirige ahí) |

Todo se despliega desde GitHub Actions; no hace falta Wrangler en ninguna máquina. El workflow corre typecheck y tests antes de desplegar, y sube los secretos del Worker desde los secretos del repo en cada deploy.

## Protección contra bots y abuso

Capas, en orden: Turnstile al abrir sesión → límites por visitante (la IP se guarda solo como hash con sal) → reglas de rate limiting del WAF → filtro de inyección y tope de mensajes por sesión → presupuesto diario y mensual del Worker → el candidato solo se crea con RUC válido y un teléfono E.164 o un correo que el visitante escribió de verdad en el chat (el modelo no puede inventarlos) → deduplicación de 3 días → más de N candidatos por día desde la misma conexión entran marcados «A revisar».

| Variable (`vars`) | Por defecto | Qué limita |
|---|---|---|
| `LIMITE_SESIONES_DIA` | 6 | conversaciones nuevas por visitante por día |
| `LIMITE_MENSAJES_DIA` | 80 | mensajes por visitante por día |
| `LIMITE_MENSAJES_SESION` | 40 | mensajes por conversación |
| `LIMITE_CANDIDATOS_DIA` | 3 | candidatos por visitante por día antes de marcar «A revisar» |

`PERSONA` elige cómo se presenta: `lucia` («Lucía, asesora virtual de Test & Control», la elegida) o `tecito`. En los dos casos dice desde el saludo que es un asistente virtual.

## Puesta en marcha (una sola vez)

1. **Token de Cloudflare.** En el panel: My Profile → API Tokens → Create Token, con permisos *Workers Scripts: Edit*, *Workers KV Storage: Edit*, *D1: Edit*, *Queues: Edit*, *Account Settings: Read*. Guardarlo en GitHub como `CLOUDFLARE_API_TOKEN`, y el Account ID como `CLOUDFLARE_ACCOUNT_ID`.
2. **Recursos.** Actions → *Setup Cloudflare resources* → Run workflow → `staging`. Copiar los dos IDs de KV y el de D1 que imprime y pegarlos en `wrangler.jsonc` (reemplazan `REEMPLAZAR_KV_*_STAGING` y `REEMPLAZAR_D1_STAGING`). Las tablas de D1 las crea el workflow *Deploy* antes de cada despliegue (`wrangler d1 migrations apply`). Repetir con `production` cuando toque.
3. **Turnstile.** En Cloudflare → Turnstile → Add widget, dominios `testcontrol.com.pe` y `digitalcompi.com`, modo *Managed*. El site key va en `wrangler.jsonc` (`TURNSTILE_SITEKEY`); el secret key va a GitHub como `TURNSTILE_SECRET_STAGING` / `_PRODUCTION`.
4. **Secretos del Worker** en GitHub (Settings → Secrets → Actions), uno por entorno:
   - `ANTHROPIC_API_KEY_*`: key del workspace "Test & Control" de la Console (TES-61).
   - `SESSION_SIGNING_KEY_*`: cadena aleatoria larga (`openssl rand -hex 32`).
   - `SHEETS_ENDPOINT_URL_*` y `SHEETS_ENDPOINT_TOKEN_*`: los que entrega Gómez al publicar el Apps Script (TES-58). Pueden faltar en staging; el Worker lo avisa en logs y sigue.
   - `SYNCRO_INTAKE_TOKEN_*`: cadena aleatoria larga, la misma que se carga en el Worker de Syncro de ese entorno.
   - **Syncro.** Cuando Syncro publique `POST /interno/tecito/candidatos` (ver `docs/contrato-syncro.md`), descomentar el service binding `SYNCRO` de cada entorno en `wrangler.jsonc`. Sin el binding, staging sigue y avisa en logs; producción no da ningún lead por entregado.
5. **Correo.** En Cloudflare → Email → Email Sending, verificar el dominio `digitalcompi.com` y crear la dirección `tecito@digitalcompi.com` (registros SPF y DKIM que indica el panel). Sin esto el binding `MAIL` falla y los leads quedan reintentando en la cola.
6. **Dominio de producción.** `tecito.digitalcompi.com` tiene que estar en una zona de Cloudflare de la cuenta; el deploy crea el registro solo (`custom_domain: true`).
7. **Rate limiting.** En Cloudflare → Security → WAF → Rate limiting rules, sobre la zona de `digitalcompi.com`: ruta `/message`, 10 requests por minuto por IP, acción *Block* 1 minuto; y una segunda regla de 40 por hora. Son parte de las capas contra bots; el Worker por sí solo no las impone.
8. Push a `main`. El workflow despliega staging y hace un smoke test a `/health` y `/widget.js`.

## Instalación en el sitio (TES-60)

Un widget HTML de Elementor en el footer global con:

```html
<script src="https://tecito.digitalcompi.com/widget.js" defer></script>
```

Para staging, la URL del Worker `*.workers.dev`. Nada más va en WordPress. La página de demostración está en `/demo`.

## Operación

- **Apagar el chat ya**: `npm run killswitch:on` (o crear la clave `killswitch` = `1` en el KV `METRICS` desde el panel). El widget pasa a mostrar solo el botón de WhatsApp. `killswitch:off` lo vuelve a prender.
- **Gasto**: claves `spend:day:AAAA-MM-DD` y `spend:month:AAAA-MM` en `METRICS`, en USD. Al superar el tope, el chat se apaga solo hasta el día o mes siguiente.
- **Conversaciones**: una fila por sesión en D1, tabla `conversaciones`: origen (canal, plataforma, campaña, término de búsqueda, línea, gclid, página), ficha, último mensaje de Tecito (dónde se cortó), si tocó WhatsApp, costo y la transcripción. La transcripción, el nombre y el contacto se borran a los 90 días; el resto queda. Consulta rápida: `npx wrangler d1 execute DB --env production --remote --command "SELECT ..."`.
- **Cotejo diario** (7:30, hora de Lima): busca leads que calificaron en los últimos 7 días y no tienen el mail, la fila de la planilla o ni siquiera llegaron a la cola, y avisa a Matías con la lista.
- **Informe semanal** (lunes 8:00, hora de Lima): por mail a Matías. Números de la semana (por origen, por búsqueda de Ads, por línea, equipos fuera de alcance, ciudades, tipo de cliente, cotejo de entrega) y, si hubo al menos 10 conversaciones y queda presupuesto, una lectura de Sonnet con hallazgos para las campañas. Los correos y teléfonos del visitante se sacan antes de mandarle texto al modelo. Cuesta unos centavos por semana y suma al mismo presupuesto del Worker.
- **Leads que no entraron a la planilla**: cola `tecito-leads-dlq` en el panel de Queues; el consumidor avisa por mail al agotar los 12 reintentos.
- **Rotar una key**: cambiar el secreto en GitHub y volver a correr el workflow *Deploy* (workflow_dispatch) para ese entorno. `wrangler secret bulk` la reemplaza.
- **Actualizar la base de conocimiento**: editar `knowledge/tecito-conocimiento.md` y `knowledge/alcance.json`, push. Los tests de `alcance` validan que los equipos sigan resolviendo.

## Desarrollo local (opcional)

```
cp .dev.vars.example .dev.vars   # completar la key de Anthropic
npm install
npm run dev                      # http://localhost:8787/demo
npm test
```

No es necesario para operar: todo lo importante corre en Actions.
