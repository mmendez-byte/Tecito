import { describe, expect, it, vi } from "vitest";
import { procesarLead } from "../src/index";
import type { Env, Lead, Session } from "../src/types";

vi.mock("../widget/demo.html", () => ({ default: "" }));
vi.mock("../widget/widget.css", () => ({ default: "" }));
vi.mock("../widget/widget.js", () => ({ default: "" }));
vi.mock("cloudflare:email", () => ({ EmailMessage: class {} }));

function kv(): KVNamespace {
  const m = new Map<string, string>();
  return { get: async (k: string) => m.get(k) ?? null, put: async (k: string, v: string) => void m.set(k, v) } as unknown as KVNamespace;
}

function armar(mensajes: string[]) {
  const send = vi.fn(async () => {});
  const enviados = vi.fn(async () => {});
  const env = { METRICS: kv(), LEADS: { send: enviados }, ENVIRONMENT: "staging" } as unknown as Env;
  const session: Session = {
    id: "a1b2c3d4-0000-4000-8000-000000000000",
    createdAt: new Date().toISOString(),
    origen: {} as Session["origen"],
    messages: mensajes.map((content) => ({ role: "user" as const, content })),
    tokensUsed: 0,
    costUsd: 0,
  };
  return { env, session, send, enviados };
}

const base: Lead = {
  empresa: "Minera Ejemplo", nombre: "Ana Torres", contacto: "", equipo: "cromatógrafo de gases", magnitud: "", cantidad: "1",
  ciudad: "Lima", plazo: "", calificacion: "FUERA DE ALCANCE", motivo: "EQUIPO FUERA DE ALCANCE", tipoCliente: "", resumen: "- Consulta por un cromatógrafo",
};

describe("procesarLead", () => {
  it("no acepta un RUC ni un teléfono que el visitante no escribió: los pide y no crea nada", async () => {
    const { env, session, send, enviados } = armar(["Necesito calibrar un cromatógrafo", "Soy Ana Torres"]);
    await procesarLead(env, session, { ...base, ruc: "20604183724", telefono: "+51987654321" }, "", send);
    expect(enviados).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledWith("text", { delta: expect.stringContaining("el RUC de su empresa") });
    expect(session.datosRechazados).toBe(1);
  });

  it("con RUC y teléfono escritos en el chat registra la solicitud con referencia", async () => {
    const { env, session, send, enviados } = armar(["Necesito calibrar un cromatógrafo", "RUC 20604183724", "mi celular es 987 654 321"]);
    await procesarLead(env, session, { ...base, ruc: "20604183724", telefono: "987654321" }, "", send);
    expect(enviados).toHaveBeenCalledTimes(1);
    const msg = (enviados.mock.calls[0] as unknown as [{ lead: Lead; referencia: string }])[0];
    expect(msg.lead.telefono).toBe("+51987654321");
    expect(msg.lead.contacto).toBe("+51987654321");
    expect(msg.referencia).toBe("TC-A1B2C3");
    expect(send).toHaveBeenCalledWith("registered", expect.objectContaining({ referencia: "TC-A1B2C3" }));
  });

  it("con RUC y solo un correo escrito en el chat también registra la solicitud", async () => {
    const { env, session, send, enviados } = armar(["Necesito calibrar un cromatógrafo", "ana.torres@minera.com.pe", "RUC 20604183724"]);
    await procesarLead(env, session, { ...base, ruc: "20604183724", correo: "Ana.Torres@minera.com.pe" }, "", send);
    expect(enviados).toHaveBeenCalledTimes(1);
    const msg = (enviados.mock.calls[0] as unknown as [{ lead: Lead }])[0];
    expect(msg.lead.correo).toBe("ana.torres@minera.com.pe");
    expect(msg.lead.telefono).toBe("");
  });

  it("no acepta un correo que el visitante no escribió", async () => {
    const { env, session, send, enviados } = armar(["Necesito calibrar un cromatógrafo", "RUC 20604183724"]);
    await procesarLead(env, session, { ...base, ruc: "20604183724", correo: "ana@minera.com.pe" }, "", send);
    expect(enviados).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledWith("text", { delta: expect.stringContaining("un número de teléfono o un correo electrónico") });
  });

  it("lo que no es calibración cierra sin pedir datos", async () => {
    const { env, session, send, enviados } = armar(["¿Hacen análisis de agua?"]);
    await procesarLead(env, session, { ...base, equipo: "", calificacion: "NO ES LEAD", motivo: "" as Lead["motivo"] }, "", send);
    expect(enviados).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledWith("closed", expect.anything());
  });
});
