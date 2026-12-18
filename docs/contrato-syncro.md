# Entrada de candidatos de Tecito a Syncro (contrato v1)

Tecito es la vía de cotización del sitio de Test & Control. Cuando un visitante deja una solicitud completa, Tecito crea el candidato en Syncro directamente, sin pasar por la planilla ni por el correo de Jackeline. Este documento es lo que Syncro tiene que implementar del otro lado.

## Lectura rápida

- Una sola ruta: `POST /interno/tecito/candidatos`, llamada de Worker a Worker por **service binding**. No hay endpoint público.
- Tecito solo manda candidatos con **RUC válido** (dígito verificador SUNAT) y **un dato de contacto**: teléfono en formato E.164 o correo electrónico, el que el visitante prefirió dar. Puede venir uno solo. Lo que no tiene RUC y al menos uno de los dos no llega a Syncro.
- Cada envío trae `Idempotency-Key` = id de la sesión del chat. Si llega dos veces, Syncro devuelve el mismo candidato.
- Origen siempre **«Tecito»**, con el resumen de la conversación y «Qué pidió» estructurado.
- Syncro asigna a Jackeline, guarda la referencia `TC-XXXXXX` que vio el visitante, y marca «A revisar» cuando viene `revisar`.
- Respuestas: `201 {id}` creado; `200 {id, creado:false}` repetido o unido a uno abierto; `4xx` rechazo definitivo (Tecito avisa a Matías y no reintenta); `5xx` Tecito reintenta.

## Conexión

| | staging | producción |
|---|---|---|
| Worker de Tecito | `tecito-staging` | `tecito` |
| Worker de Syncro (binding `SYNCRO`) | `syncro-prueba` | `syncro-tc` |
| Secreto compartido | `SYNCRO_INTAKE_TOKEN` en los dos Workers, distinto por entorno | ídem |

El binding está comentado en `wrangler.jsonc` hasta que Syncro publique la ruta: un binding a un Worker sin esa ruta no rompe el deploy, pero uno a un Worker inexistente sí.

La URL que usa Tecito es `https://syncro.interno/interno/tecito/candidatos`. Con service binding el host no importa; Syncro tiene que mirar solo el path. Syncro debe rechazar esta ruta cuando el pedido llega desde internet (con service binding el pedido no trae `CF-Connecting-IP`; si lo trae, 404).

## Pedido

```
POST /interno/tecito/candidatos
Authorization: Bearer <SYNCRO_INTAKE_TOKEN>
Idempotency-Key: <sessionId de Tecito>
Content-Type: application/json
```

```json
{
  "version": 1,
  "idExterno": "a1b2c3d4-…",
  "referencia": "TC-A1B2C3",
  "origen": "Tecito",
  "creadoEn": "2026-12-17T14:05:00.000Z",
  "empresa": { "ruc": "20604183724", "razonSocial": "Minera Ejemplo S.A.C." },
  "contacto": { "nombre": "Ana Torres", "telefono": "+51987654321", "correo": "", "cargo": "Jefa de calidad" },
  "quePidio": {
    "texto": "3 manómetros de 0 a 100 bar, en planta en Arequipa",
    "equipo": "manómetro",
    "magnitud": "presión",
    "cantidad": "3",
    "rango": "0 a 100 bar",
    "servicio": "en planta",
    "ciudad": "Arequipa",
    "plazo": ""
  },
  "calificacion": "CALIFICA",
  "revisar": null,
  "resumen": ["- Calibración anual por auditoría ISO 9001", "- Preguntó por precio"],
  "preguntoPrecio": true,
  "fueraDeHorario": false,
  "duplicadoDe": null,
  "atribucion": {
    "canal": "Google Ads", "plataforma": "google", "campania": "presion-lima",
    "termino": "calibracion de manometros", "gclid": "…",
    "urlEntrada": "https://testcontrol.com.pe/…", "pagina": "/servicios/presion/"
  }
}
```

### Campos

- `idExterno`: id de la sesión del chat. Es la clave de idempotencia y el vínculo con la conversación guardada en Tecito (D1, 90 días con transcripción).
- `referencia`: lo que el visitante ve en pantalla al terminar. Jackeline la puede nombrar al escribirle.
- `empresa.ruc`: 11 dígitos, prefijo 10/15/16/17/20, dígito verificador correcto. `razonSocial` puede venir vacía: Syncro la completa desde su base de empresas o la de Obsidian si la tiene.
- `contacto.telefono` y `contacto.correo`: al menos uno trae valor; el otro puede venir vacío. El teléfono va en E.164 (`+` y dígitos; un celular peruano siempre es `+519XXXXXXXX`) y el correo en minúsculas. Lucía pide un solo dato y no insiste con el segundo, así que lo normal es que venga uno.
- `calificacion`: solo `CALIFICA` o `FUERA DE ALCANCE`. Lo que no es calibración no llega a Syncro.
- `revisar`: texto para Jackeline cuando hay algo que confirmar antes de cotizar. Casos hoy: fuera del alcance acreditado; varias solicitudes en el día desde la misma conexión.
- `resumen`: hasta 8 líneas, sin datos personales.
- `fueraDeHorario`: la solicitud entró fuera de L–V 8:30–18:00 de Lima. Al visitante se le dijo cuándo le escriben.
- `duplicadoDe`: si en los últimos 3 días entró otra solicitud con el mismo RUC y el mismo teléfono o correo, el `idExterno` de aquella.
- `atribucion`: de dónde vino el visitante, para el informe de campañas. Puede venir con campos vacíos.

## Qué hace Syncro

1. Valida el token y la versión. Token mal: `401`. Versión desconocida, falta `empresa.ruc`, o vienen vacíos `contacto.telefono` y `contacto.correo` a la vez: `422` con `{error}`.
2. Si ya existe un candidato con ese `idExterno`: `200 {id, creado:false}` sin tocar nada.
3. Si hay un candidato **abierto** de la misma empresa (RUC) y el mismo teléfono o correo: suma esta solicitud a su actividad (texto libre con el resumen y «qué pidió») y responde `200 {id, creado:false}`.
4. Si no: busca o crea la empresa por RUC, busca o crea el contacto por teléfono o por correo (el que venga), crea el candidato con origen «Tecito», asignado a Jackeline, con «Qué pidió» cargado y la referencia guardada. Si `revisar` viene con texto, lo marca «A revisar» y muestra ese texto en la ficha. Responde `201 {id}`.
5. El candidato entra sin calificar: la calificación de Tecito es una sugerencia; la decide Jackeline como cualquier otro.

## Errores y reintentos

- `5xx` o sin respuesta: Tecito reintenta desde la cola (12 intentos cada 15 minutos, unas 3 horas) y después va a la cola de descarte con aviso a Matías.
- `4xx`: rechazo definitivo. Tecito no reintenta, deja la conversación marcada como rechazada y le manda un aviso a Matías con el cuerpo de la respuesta.
- El cotejo diario de Tecito lista las solicitudes que calificaron y no tienen candidato en Syncro.

Tecito siempre manda además el mail de aviso a Jackeline, después del alta en Syncro, como respaldo mientras dure la puesta en marcha.
