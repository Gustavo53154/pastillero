import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import schema from "../convex/schema";
import authTest from "@convex-dev/auth/test";
import passwordTest from "@convex-dev/auth/components/password/test";
import usernameTest from "@convex-dev/auth/components/username/test";

const modules = import.meta.glob("../convex/**/*.ts");
const KEY = "clave-de-prueba-123";

function setup() {
  const t = convexTest(schema, modules);
  authTest.registerCore(t);
  passwordTest.registerPassword(t);
  usernameTest.registerUsername(t);
  return t;
}
type T = ReturnType<typeof setup>;

async function login(t: T, dni: string, password: string) {
  const r = await t.mutation(api.auth.signInWithUsernamePassword, { username: dni, password });
  if (r.status !== "complete") throw new Error("login falló: " + JSON.stringify(r));
  return t.withIdentity(authTest.sessionIdentity(r.tokens));
}

// 15:00 en Lima = 20:00 UTC
const at = (iso: string) => vi.setSystemTime(new Date(iso));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  at("2026-12-17T20:00:00Z");
  process.env.DEVICE_KEY = KEY;
  process.env.CONVEX_CLOUD_URL = "https://test.convex.cloud";
  process.env.CONVEX_SITE_URL = "https://test.convex.site";
});
afterEach(() => vi.useRealTimers());

async function seeded() {
  const t = setup();
  await t.mutation(internal.seed.init, { demo: true });
  await t.mutation(api.device.poll, { key: KEY }); // el dispositivo se conecta
  return t;
}

async function tokenOnOled(t: T) {
  const p = await t.mutation(api.device.poll, { key: KEY });
  const line = p.screen?.lines.find((l) => l.startsWith("#"));
  if (!line) throw new Error("no hay token en pantalla: " + JSON.stringify(p));
  return { token: line.slice(1).replace(/ /g, ""), poll: p };
}

async function enroll(t: T, dni: string, pw: string) {
  const u = await login(t, dni, pw);
  const sid = await u.mutation(api.sessions.start, { purpose: "registro" });
  const { token } = await tokenOnOled(t);
  const r = await u.mutation(api.sessions.submitToken, { sessionId: sid, token });
  expect(r.ok).toBe(true);
  const p = await t.mutation(api.device.poll, { key: KEY });
  const cmd = p.commands.find((c) => c.kind === "enroll")!;
  expect(cmd).toBeTruthy();
  await t.mutation(api.device.commandResult, { key: KEY, commandId: cmd.id, ok: true, fingerId: cmd.fingerId });
  return { u, fingerId: cmd.fingerId };
}

describe("dispensador", () => {
  test("clave del dispositivo", async () => {
    const t = setup();
    await expect(t.mutation(api.device.poll, { key: "mala" })).rejects.toThrow();
  });

  test("admin crea usuarios y primer ingreso", async () => {
    const t = await seeded();
    const admin = await login(t, "10000001", "Admin12345");
    const docs = await admin.query(api.users.doctors, {});
    expect(docs.length).toBe(2);
    const med = await admin.mutation(api.users.create, { role: "medico", dni: "20000009", name: "Dr. Nuevo" });
    const pac = await admin.mutation(api.users.create, { role: "paciente", dni: "30000009", name: "Pedro Nuevo", doctorId: docs[0].id });
    await expect(admin.mutation(api.users.create, { role: "paciente", dni: "30000010", name: "Sin Medico" })).rejects.toThrow();
    await expect(admin.mutation(api.users.create, { role: "medico", dni: "20000009", name: "Repetido" })).rejects.toThrow(/DNI/);

    const p = await login(t, "30000009", pac.tempPassword);
    expect((await p.query(api.users.me, {}))!.mustChangePassword).toBe(true);
    await p.mutation(api.users.setInitialPassword, { newPassword: "MiClaveNueva1" });
    expect((await p.query(api.users.me, {}))!.mustChangePassword).toBe(false);
    await login(t, "30000009", "MiClaveNueva1");
    await login(t, "20000009", med.tempPassword);

    // médico crea paciente asignado a sí mismo
    const lopez = await login(t, "20000001", "Medico12345");
    await lopez.mutation(api.users.createPatient, { dni: "30000011", name: "Paciente de Lopez" });
    const ov = await lopez.query(api.tracking.doctorOverview, {});
    expect(ov.patients.map((x) => x.name)).toContain("Paciente de Lopez");
    // el médico no puede ver pacientes de otro
    const ramos = await login(t, "20000002", "Medico12345");
    const luis = (await admin.query(api.users.list, {})).find((u) => u.dni === "30000002")!;
    await expect(ramos.query(api.schedules.forPatient, { patientId: luis.id })).rejects.toThrow();
  });

  test("huellero deshabilitado: el token habilita la entrega sin huella", async () => {
    const t = await seeded();
    const admin = await login(t, "10000001", "Admin12345");
    const luis = await login(t, "30000002", "Paciente12345"); // sin huella registrada
    // Con el huellero habilitado se exige la huella
    await expect(luis.mutation(api.sessions.start, { purpose: "dia" })).rejects.toThrow(/huella/);

    await admin.mutation(api.sessions.setFingerDisabled, { disabled: true });
    expect((await luis.query(api.tracking.deviceStatus, {})).fingerDisabled).toBe(true);
    await expect(luis.mutation(api.sessions.setFingerDisabled, { disabled: false })).rejects.toThrow();
    await expect(luis.mutation(api.sessions.start, { purpose: "registro" })).rejects.toThrow(/deshabilitado/);

    const sid = await luis.mutation(api.sessions.start, { purpose: "dia" });
    const { token } = await tokenOnOled(t);
    expect((await luis.mutation(api.sessions.submitToken, { sessionId: sid, token: "000" })).ok).toBe(false);
    const ok = await luis.mutation(api.sessions.submitToken, { sessionId: sid, token });
    expect(ok.ok).toBe(true);
    expect((await luis.query(api.sessions.mine, {}))!.status).toBe("sin_huella");

    // el dispositivo recibe la entrega en el siguiente poll, sin huella
    const p = await t.mutation(api.device.poll, { key: KEY });
    expect(p.dispense?.action).toBe("dispense");
    if (p.dispense?.action !== "dispense") return;
    expect(p.dispense.counts).toEqual([0, 2, 3]); // todo lo que falta hoy
    await t.mutation(api.device.dispenseResult, { key: KEY, dispenseId: p.dispense.dispenseId, delivered: [0, 2, 3], positions: [0, 2, 3] });
    expect((await luis.query(api.sessions.mine, {}))!.status).toBe("listo");
    expect((await luis.query(api.tracking.myToday, {})).remaining).toBe(0);
    // un segundo poll no entrega otra vez
    expect((await t.mutation(api.device.poll, { key: KEY })).dispense).toBeUndefined();

    await admin.mutation(api.sessions.setFingerDisabled, { disabled: false });
    expect((await luis.query(api.tracking.deviceStatus, {})).fingerDisabled).toBe(false);
  });

  test("registro de huella, modo rápido (se acumulan) y dosis del día", async () => {
    const t = await seeded();
    const { u: luis, fingerId } = await enroll(t, "30000002", "Paciente12345");
    expect((await luis.query(api.users.me, {}))!.hasFinger).toBe(true);

    // 15:00: dosis de 06 (Losartán + Metformina) y 14 (Metformina) => M2:1, M3:2
    const r = await t.mutation(api.device.finger, { key: KEY, fingerId });
    expect(r.action).toBe("dispense");
    if (r.action !== "dispense") return;
    expect(r.counts).toEqual([0, 1, 2]);
    const res = await t.mutation(api.device.dispenseResult, { key: KEY, dispenseId: r.dispenseId, delivered: [0, 1, 2], positions: [0, 1, 2] });
    expect(res.lines[0]).toBe("ENTREGA COMPLETA");
    const today = await luis.query(api.tracking.myToday, {});
    expect(today.remaining).toBe(2);

    const again = await t.mutation(api.device.finger, { key: KEY, fingerId });
    expect(again.action).toBe("message");
    expect(again.lines.join(" ")).toMatch(/este turno/);

    // Tomar dosis del día: Losartán 18 y Metformina 22
    const sid = await luis.mutation(api.sessions.start, { purpose: "dia" });
    const { token } = await tokenOnOled(t);
    const early = await t.mutation(api.device.finger, { key: KEY, fingerId });
    expect(early.lines.join(" ")).toMatch(/token/);
    expect((await luis.mutation(api.sessions.submitToken, { sessionId: sid, token: "000" })).ok).toBe(false);
    expect((await luis.mutation(api.sessions.submitToken, { sessionId: sid, token })).ok).toBe(true);
    const d = await t.mutation(api.device.finger, { key: KEY, fingerId });
    expect(d.action).toBe("dispense");
    if (d.action !== "dispense") return;
    expect(d.counts).toEqual([0, 1, 1]);
    await t.mutation(api.device.dispenseResult, { key: KEY, dispenseId: d.dispenseId, delivered: [0, 1, 1], positions: [0, 2, 3] });
    expect((await luis.query(api.tracking.myToday, {})).remaining).toBe(0);
    const s = await luis.query(api.sessions.mine, {});
    expect(s!.status).toBe("listo");
    expect(s!.active).toBe(false);

    const done = await t.mutation(api.device.finger, { key: KEY, fingerId });
    expect(done.lines.join(" ")).toMatch(/todas/);
    await expect(luis.mutation(api.sessions.start, { purpose: "dia" })).rejects.toThrow(/todas/);

    // stock: M2 7-2=5, M3 7-3=4
    const admin = await login(t, "10000001", "Admin12345");
    const inv = await admin.query(api.meds.inventory, {});
    expect(inv.modules.map((m) => m.pills)).toEqual([7, 5, 4]);

    // recarga en dos pasos: sin preparar no se puede
    await expect(admin.mutation(api.meds.refill, {})).rejects.toThrow(/Preparar/);
    await admin.mutation(api.meds.prepareRefill, { module: 3 });
    expect((await admin.query(api.meds.inventory, {})).homing).toBe(true);
    const p = await t.mutation(api.device.poll, { key: KEY });
    const home = p.commands.find((c) => c.kind === "home")!;
    expect(home.module).toBe(3);
    const hr = await t.mutation(api.device.commandResult, { key: KEY, commandId: home.id, ok: true, positions: [0, 2, 0] });
    expect(hr.lines[0]).toBe("LISTO PARA CARGAR");
    let inv2 = await admin.query(api.meds.inventory, {});
    expect(inv2.homing).toBe(false);
    expect(inv2.modules.map((m) => m.prepared)).toEqual([false, false, true]);
    expect(inv2.modules.map((m) => m.pills)).toEqual([7, 5, 0]);
    expect(await admin.mutation(api.meds.refill, {})).toEqual([3]);
    inv2 = await admin.query(api.meds.inventory, {});
    expect(inv2.modules.map((m) => m.pills)).toEqual([7, 5, 7]);
    expect(inv2.modules.map((m) => m.prepared)).toEqual([false, false, false]);
    expect((await admin.query(api.meds.inventory, {})).lastRefill?.byName).toBe("Admin general");
  });

  test("antes de la hora y dispositivo ocupado", async () => {
    at("2026-12-17T10:00:00Z"); // 05:00 Lima (convex-test no deja retroceder el reloj)
    const t = await seeded();
    const { fingerId } = await enroll(t, "30000002", "Paciente12345");
    const r = await t.mutation(api.device.finger, { key: KEY, fingerId });
    expect(r.lines.join(" ")).toMatch(/AUN NO ES HORA|Aun no es hora/i);

    // Ana con sesión activa: Luis no puede entrar
    const ana = await login(t, "30000001", "Temporal123");
    await expect(ana.mutation(api.sessions.start, { purpose: "registro" })).rejects.toThrow(/contraseña/);
    await ana.mutation(api.users.setInitialPassword, { newPassword: "AnaClave2026" });
    await ana.mutation(api.sessions.start, { purpose: "registro" });
    const busy = await t.mutation(api.device.finger, { key: KEY, fingerId });
    expect(busy.lines.join(" ")).toMatch(/OCUPADO/);
    const luis = await login(t, "30000002", "Paciente12345");
    await expect(luis.mutation(api.sessions.start, { purpose: "dia" })).rejects.toThrow(/en uso|programadas|todas/);

    // el token vence a los 120 s
    at("2026-12-17T10:02:30Z");
    await t.mutation(api.device.poll, { key: KEY });
    const s = await ana.query(api.sessions.mine, {});
    expect(s!.status).toBe("expirado");
  });

  test("huella duplicada de una prueba vieja se adopta", async () => {
    const t = await seeded();
    const ana = await login(t, "30000001", "Temporal123");
    await ana.mutation(api.users.setInitialPassword, { newPassword: "AnaClave2026" });
    const sid = await ana.mutation(api.sessions.start, { purpose: "registro" });
    const { token } = await tokenOnOled(t);
    await ana.mutation(api.sessions.submitToken, { sessionId: sid, token });
    const p = await t.mutation(api.device.poll, { key: KEY });
    const cmd = p.commands[0];
    await t.mutation(api.device.commandResult, { key: KEY, commandId: cmd.id, ok: false, info: "DUP:57" });
    const admin = await login(t, "10000001", "Admin12345");
    const row = (await admin.query(api.users.list, {})).find((u) => u.dni === "30000001")!;
    expect(row.fingerId).toBe(57);
  });

  test("recuperar contraseña con la huella", async () => {
    const t = await seeded();
    const { fingerId } = await enroll(t, "30000002", "Paciente12345");
    await expect(t.mutation(api.sessions.startReset, { dni: "20000001" })).rejects.toThrow(/administrador/);
    const { sessionId, secret } = await t.mutation(api.sessions.startReset, { dni: "30000002" });
    const scr = await t.mutation(api.device.poll, { key: KEY });
    expect(scr.screen!.lines[0]).toBe("RECUPERAR CLAVE");
    const wrong = await t.mutation(api.device.finger, { key: KEY, fingerId: fingerId + 1 });
    expect(wrong.lines.join(" ")).toMatch(/NO/);
    await expect(t.mutation(api.sessions.completeReset, { sessionId, secret, newPassword: "OtraClave2026" })).rejects.toThrow();
    const ok = await t.mutation(api.device.finger, { key: KEY, fingerId });
    expect(ok.lines.join(" ")).toMatch(/VERIFICADA/);
    expect((await t.query(api.sessions.resetStatus, { sessionId, secret }))!.status).toBe("verificado");
    expect(await t.query(api.sessions.resetStatus, { sessionId, secret: "x" })).toBeNull();
    await t.mutation(api.sessions.completeReset, { sessionId, secret, newPassword: "OtraClave2026" });
    await login(t, "30000002", "OtraClave2026");
  });

  test("respaldo sin internet", async () => {
    const t = await seeded();
    const { u: luis, fingerId } = await enroll(t, "30000002", "Paciente12345");
    const snap = await t.query(api.device.snapshot, { key: KEY });
    const mine = snap.i.filter((x) => x[0] === fingerId);
    expect(mine.length).toBe(5); // 2 Losartán + 3 Metformina
    const due = mine.filter((x) => (x[1] as number) <= 15).map((x) => x[4] as string);
    const r = await t.mutation(api.device.syncOffline, { key: KEY, events: [{ f: fingerId, ts: Date.now(), k: due, p: [0, 1, 2] }] });
    expect(r.saved).toBe(3);
    const again = await t.mutation(api.device.syncOffline, { key: KEY, events: [{ f: fingerId, ts: Date.now(), k: due }] });
    expect(again.saved).toBe(0);
    expect((await luis.query(api.tracking.myToday, {})).remaining).toBe(2);
  });

  test("programación con aumento futuro y catálogo", async () => {
    const t = await seeded();
    const lopez = await login(t, "20000001", "Medico12345");
    const cat = await lopez.query(api.meds.catalog, {});
    expect(cat.slice(0, 3).every((m) => m.loaded)).toBe(true);
    expect(cat.filter((m) => !m.loaded).length).toBe(18);
    const ov = await lopez.query(api.tracking.doctorOverview, {});
    const luis = ov.patients.find((p) => p.dni === "30000002")!;
    const rows = await lopez.query(api.schedules.forPatient, { patientId: luis.id });
    expect(rows.filter((r) => r.state === "futura").length).toBe(1);
    const notLoaded = cat.find((m) => !m.loaded)!;
    await expect(
      lopez.mutation(api.schedules.add, { patientId: luis.id, medicationId: notLoaded.id, timesPerDay: 1, qty: 1, fromDate: "2026-12-17" }),
    ).rejects.toThrow(/cargado/);
    // 4 días después Metformina sube a 2 por toma
    at("2026-12-21T20:00:00Z");
    await t.mutation(api.device.poll, { key: KEY });
    const { fingerId } = await enroll(t, "30000002", "Paciente12345");
    const r = await t.mutation(api.device.finger, { key: KEY, fingerId });
    if (r.action !== "dispense") throw new Error(JSON.stringify(r));
    expect(r.counts).toEqual([0, 1, 4]);
  });

  test("en recarga no entrega", async () => {
    const t = await seeded();
    const { fingerId } = await enroll(t, "30000002", "Paciente12345");
    const admin = await login(t, "10000001", "Admin12345");
    await admin.mutation(api.meds.prepareRefill, {});
    const p = await t.mutation(api.device.poll, { key: KEY });
    await t.mutation(api.device.commandResult, { key: KEY, commandId: p.commands[0].id, ok: true, positions: [0, 0, 0] });
    const r = await t.mutation(api.device.finger, { key: KEY, fingerId });
    expect(r.action).toBe("message");
    expect(r.lines[0]).toBe("SIN STOCK");
    expect(await admin.mutation(api.meds.refill, {})).toEqual([1, 2, 3]);
    const ok = await t.mutation(api.device.finger, { key: KEY, fingerId });
    expect(ok.action).toBe("dispense");
  });
});
