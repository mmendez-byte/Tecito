import { describe, expect, it } from "vitest";
import { datosParaCandidato, normalizarWhatsapp, pedirDatosFaltantes, referenciaDeSesion, rucValido } from "../src/datos";
import { cuandoLeEscriben, enHorario } from "../src/horario";

describe("rucValido", () => {
  it("acepta RUC con dígito verificador correcto, con o sin espacios", () => {
    expect(rucValido("20604183724")).toBe(true);
    expect(rucValido("20519377463")).toBe(true);
    expect(rucValido("RUC 2060 4183 724")).toBe(true);
  });
  it("rechaza dígito verificador equivocado, largo distinto, DNI y prefijos que no existen", () => {
    expect(rucValido("20604183725")).toBe(false);
    expect(rucValido("2060418372")).toBe(false);
    expect(rucValido("45781236")).toBe(false);
    expect(rucValido("30604183724")).toBe(false);
  });
});

describe("normalizarWhatsapp", () => {
  it("celular peruano de 9 dígitos: le agrega +51", () => {
    expect(normalizarWhatsapp("987 654 321")).toBe("+51987654321");
    expect(normalizarWhatsapp("51987654321")).toBe("+51987654321");
    expect(normalizarWhatsapp("+51 987-654-321")).toBe("+51987654321");
  });
  it("respeta el código de país de otros países", () => {
    expect(normalizarWhatsapp("+56 9 8765 4321")).toBe("+56987654321");
    expect(normalizarWhatsapp("0056987654321")).toBe("+56987654321");
  });
  it("rechaza fijos peruanos, números cortos y texto", () => {
    expect(normalizarWhatsapp("12345")).toBeNull();
    expect(normalizarWhatsapp("+51 1 4567890")).toBeNull();
    expect(normalizarWhatsapp("014567890")).toBeNull();
    expect(normalizarWhatsapp("no tengo")).toBeNull();
  });
});

describe("datosParaCandidato", () => {
  it("pide RUC y WhatsApp válidos antes de crear el candidato", () => {
    const f = datosParaCandidato({ equipo: "manómetro", nombre: "Ana", ruc: "20604183725", whatsapp: "123" });
    expect(f).toEqual({ ok: false, faltan: ["ruc", "whatsapp"] });
    expect(pedirDatosFaltantes(f)).toBe(
      "Para registrar su solicitud necesito el RUC de su empresa (11 dígitos) y un WhatsApp con código de país, por ejemplo +51 987 654 321. ¿Me lo indica, por favor?",
    );
    expect(datosParaCandidato({ equipo: "manómetro", nombre: "Ana", ruc: "20604183724", whatsapp: "987654321" }).ok).toBe(true);
  });
  it("la referencia sale de la sesión", () => {
    expect(referenciaDeSesion("a1b2c3d4-0000-0000-0000-000000000000")).toBe("TC-A1B2C3");
  });
});

describe("horario de Lima", () => {
  // Lima es UTC-5
  it("lunes 10:00 en Lima está en horario", () => {
    expect(enHorario(new Date("2026-12-14T15:00:00Z"))).toBe(true);
  });
  it("viernes 19:00 y sábado: le escriben el lunes", () => {
    expect(enHorario(new Date("2026-12-19T00:00:00Z"))).toBe(false);
    expect(cuandoLeEscriben(new Date("2026-12-19T00:00:00Z"))).toContain("el lunes desde las 8:30");
    expect(cuandoLeEscriben(new Date("2026-12-19T16:00:00Z"))).toContain("el lunes desde las 8:30");
  });
  it("martes 7:00: hoy desde las 8:30; martes 20:00: mañana", () => {
    expect(cuandoLeEscriben(new Date("2026-12-15T12:00:00Z"))).toContain("hoy desde las 8:30");
    expect(cuandoLeEscriben(new Date("2026-12-16T01:00:00Z"))).toContain("mañana desde las 8:30");
  });
});
