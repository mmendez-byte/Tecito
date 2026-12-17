/**
 * Horario de atención comercial en Lima (UTC-5, sin horario de verano).
 * A VALIDAR con Test & Control: lunes a viernes de 8:30 a 18:00, sin feriados cargados.
 */
const INICIO_MIN = 8 * 60 + 30;
const FIN_MIN = 18 * 60;

export function horaLima(ahora = new Date()): { dia: number; minutos: number } {
  const lima = new Date(ahora.getTime() - 5 * 60 * 60 * 1000);
  return { dia: lima.getUTCDay(), minutos: lima.getUTCHours() * 60 + lima.getUTCMinutes() };
}

export function enHorario(ahora = new Date()): boolean {
  const { dia, minutos } = horaLima(ahora);
  return dia >= 1 && dia <= 5 && minutos >= INICIO_MIN && minutos < FIN_MIN;
}

/** Cuándo le escribe la asesora comercial, dicho de usted, para el cierre de la conversación. */
export function cuandoLeEscriben(ahora = new Date()): string {
  if (enHorario(ahora)) return "Jackeline, nuestra asesora comercial, le escribe por WhatsApp en el transcurso del día.";
  const { dia, minutos } = horaLima(ahora);
  const antesDeAbrir = dia >= 1 && dia <= 5 && minutos < INICIO_MIN;
  if (antesDeAbrir) return "Jackeline, nuestra asesora comercial, le escribe por WhatsApp hoy desde las 8:30.";
  const proximo = dia === 5 || dia === 6 || dia === 0 ? "el lunes" : "mañana";
  return `Jackeline, nuestra asesora comercial, le escribe por WhatsApp ${proximo} desde las 8:30.`;
}
