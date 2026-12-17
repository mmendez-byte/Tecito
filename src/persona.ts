import type { Env } from "./types";

/**
 * Cómo se presenta el asistente al visitante. Se elige con la variable PERSONA.
 * En los dos casos avisa desde el saludo que es un asistente virtual.
 * El nombre interno del sistema y el origen en Syncro siguen siendo «Tecito».
 */
export interface Persona {
  clave: "lucia" | "tecito";
  nombre: string;
  rol: string;
  saludo: string;
}

const PERSONAS: Record<Persona["clave"], Persona> = {
  lucia: {
    clave: "lucia",
    nombre: "Lucía",
    rol: "asesora virtual de Test & Control",
    saludo:
      "Buenos días, soy Lucía, la asesora virtual de Test & Control. Le ayudo a cotizar la calibración de sus equipos y dejo su solicitud registrada para nuestra asesora comercial. ¿Qué equipo necesita calibrar?",
  },
  tecito: {
    clave: "tecito",
    nombre: "Tecito",
    rol: "asistente virtual de Test & Control",
    saludo:
      "Hola, soy Tecito, el asistente virtual de Test & Control. Le ayudo a cotizar la calibración de sus equipos y dejo su solicitud registrada para nuestra asesora comercial. ¿Qué equipo necesita calibrar?",
  },
};

export function persona(env: Pick<Env, "PERSONA">): Persona {
  return PERSONAS[(env.PERSONA as Persona["clave"]) ?? "tecito"] ?? PERSONAS.tecito;
}
