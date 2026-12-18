/// <reference types="node" />
/**
 * API del dispensador (ESP32-C3). El ESP32 llama estas funciones por HTTPS con
 * la API HTTP de Convex: POST <CONVEX_URL>/api/mutation (o /api/query) con
 * { "path": "device:poll", "args": { "key": "...", ... }, "format": "json" }.
 * Cada llamada lleva la clave del dispositivo (variable de entorno DEVICE_KEY).
 */
import { v, type Infer } from "convex/values";
import { mutation, query } from "./_generated/server";
import type { MutationCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import {
  DEVICE_CODE,
  MODULES,
  MODULE_CAPACITY,
  type Dose,
  activeSession,
  dosesFor,
  dueNow,
  fail,
  firstName,
  getDevice,
  lima,
  moduleRows,
  oled,
  remainingToday,
  takenKeys,
} from "./lib";

function checkKey(key: string) {
  // Se lee con process.env para que funcione sin regenerar tipos; ver CLAUDE.md.
  // eslint-disable-next-line @convex-dev/no-process-env
  const expected = process.env.DEVICE_KEY;
  if (!expected) fail("NO_DEVICE_KEY", "Falta configurar DEVICE_KEY en Convex.");
  if (key.length !== expected.length) fail("BAD_KEY", "Clave de dispositivo incorrecta.");
  let diff = 0;
  for (let i = 0; i < key.length; i++) diff |= key.charCodeAt(i) ^ expected.charCodeAt(i);
  if (diff !== 0) fail("BAD_KEY", "Clave de dispositivo incorrecta.");
}

const vLines = v.array(v.string());
const screen = (...lines: string[]) => lines.slice(0, 4).map((l) => oled(l));

const vFingerResult = v.union(
  v.object({
    action: v.literal("dispense"),
    dispenseId: v.id("dispenses"),
    counts: v.array(v.number()), // pastillas por módulo [M1, M2, M3]
    lines: vLines,
  }),
  v.object({ action: v.literal("message"), lines: vLines, beep: v.number() }),
);

// ---------------------------------------------------------------------------
// poll: latido + pantalla de la sesión activa + comandos pendientes
// ---------------------------------------------------------------------------
export const poll = mutation({
  args: {
    key: v.string(),
    temp: v.optional(v.number()),
    hum: v.optional(v.number()),
    rssi: v.optional(v.number()),
    fw: v.optional(v.string()),
    fpCount: v.optional(v.number()),
  },
  returns: v.object({
    t: v.number(), // epoch ms del servidor
    date: v.string(),
    h: v.number(),
    m: v.number(),
    next: v.number(), // ms hasta el siguiente poll
    screen: v.union(
      v.null(),
      v.object({ lines: vLines, expiresAt: v.number() }), // "{s}" = segundos que faltan
    ),
    // Entrega sin huella (huellero deshabilitado): mismo formato que la respuesta de `finger`.
    dispense: v.optional(vFingerResult),
    commands: v.array(
      v.object({
        id: v.id("deviceCommands"),
        kind: v.union(v.literal("home"), v.literal("enroll"), v.literal("delete_finger")),
        module: v.number(),
        fingerId: v.number(),
      }),
    ),
  }),
  handler: async (ctx, args) => {
    checkKey(args.key);
    const now = Date.now();
    const L = lima(now);

    // Latido (se escribe como mucho cada 20 s para no despertar a la web de más)
    const d = await getDevice(ctx);
    const tele = { temp: args.temp, hum: args.hum, rssi: args.rssi, fw: args.fw, fpCount: args.fpCount };
    if (!d) {
      await ctx.db.insert("devices", { code: DEVICE_CODE, lastSeenAt: now, ...tele });
    } else if (now - d.lastSeenAt > 20_000) {
      await ctx.db.patch("devices", d._id, {
        lastSeenAt: now,
        temp: args.temp ?? d.temp,
        hum: args.hum ?? d.hum,
        rssi: args.rssi ?? d.rssi,
        fw: args.fw ?? d.fw,
        fpCount: args.fpCount ?? d.fpCount,
        offline: false,
      });
    }

    // Sesiones vencidas
    const actives = await ctx.db
      .query("deviceSessions")
      .withIndex("by_device_active", (q) => q.eq("deviceCode", DEVICE_CODE).eq("active", true))
      .take(10);
    for (const s of actives) {
      if (s.expiresAt <= now) {
        await ctx.db.patch("deviceSessions", s._id, { active: false, status: "expirado", message: "El tiempo terminó." });
      }
    }
    const s = await activeSession(ctx, DEVICE_CODE, now);

    // Comandos: los "sent" que el dispositivo nunca confirmó vuelven a fallar
    const sent = await ctx.db
      .query("deviceCommands")
      .withIndex("by_device_status", (q) => q.eq("deviceCode", DEVICE_CODE).eq("status", "sent"))
      .take(20);
    for (const c of sent) {
      if (now - (c.sentAt ?? 0) > 150_000) await failCommand(ctx, c, "El dispensador no respondió.");
    }
    const pending = await ctx.db
      .query("deviceCommands")
      .withIndex("by_device_status", (q) => q.eq("deviceCode", DEVICE_CODE).eq("status", "pending"))
      .take(3);
    for (const c of pending) await ctx.db.patch("deviceCommands", c._id, { status: "sent", sentAt: now });

    // Huellero deshabilitado: el token ya fue validado en la web, se entrega sin huella.
    let dispense: Infer<typeof vFingerResult> | undefined;
    if (s && s.status === "sin_huella") {
      const p = await ctx.db.get("users", s.patientId);
      const r = await remainingToday(ctx, s.patientId, now);
      await ctx.db.patch("deviceSessions", s._id, { active: false, status: "listo" });
      if (!p || !r.ok) {
        dispense = { action: "message", lines: screen("AVISO", ...wrap(r.ok ? "Usuario no encontrado." : r.error)), beep: 3 };
      } else {
        dispense = await planDispense(ctx, p, r.date, [...r.doses], "sin_huella");
      }
    }

    let scr: { lines: string[]; expiresAt: number } | null = null;
    if (s && !dispense) {
      const p = await ctx.db.get("users", s.patientId);
      const name = firstName(p?.name ?? "");
      if (s.status === "token") {
        scr = {
          lines: screen(s.purpose === "registro" ? `REGISTRO: ${name}` : `SESION: ${name}`, "Token de acceso:", "#" + s.token.split("").join(" "), "Expira en {s} s"),
          expiresAt: s.expiresAt,
        };
      } else if (s.status === "esperando_huella") {
        scr = {
          lines: screen(s.purpose === "recuperar" ? "RECUPERAR CLAVE" : `HOLA ${name}`, s.purpose === "recuperar" ? name : "Token correcto", "Coloca tu huella", "Expira en {s} s"),
          expiresAt: s.expiresAt,
        };
      }
    }

    const next = s || pending.length > 0 ? 1000 : L.hour < 5 ? 20_000 : 8000;
    return {
      t: now,
      date: L.date,
      h: L.hour,
      m: L.minute,
      next,
      screen: scr,
      dispense,
      commands: pending.map((c) => ({ id: c._id, kind: c.kind, module: c.module ?? 0, fingerId: c.fingerId ?? 0 })),
    };
  },
});

async function failCommand(ctx: MutationCtx, c: Doc<"deviceCommands">, why: string) {
  await ctx.db.patch("deviceCommands", c._id, { status: "failed", result: why });
  if (c.kind === "enroll" && c.sessionId) {
    const s = await ctx.db.get("deviceSessions", c.sessionId);
    if (s && s.active) {
      await ctx.db.patch("deviceSessions", s._id, { active: false, status: "cancelado", message: why });
    }
  }
}

// ---------------------------------------------------------------------------
// finger: el sensor reconoció (o no) una huella
// ---------------------------------------------------------------------------
export const finger = mutation({
  args: { key: v.string(), fingerId: v.number() },
  returns: vFingerResult,
  handler: async (ctx, { key, fingerId }) => {
    checkKey(key);
    const now = Date.now();
    const msg = (beep: number, ...lines: string[]) => ({ action: "message" as const, lines: screen(...lines), beep });

    const patient =
      fingerId > 0
        ? await ctx.db.query("users").withIndex("by_fingerId", (q) => q.eq("fingerId", fingerId)).first()
        : null;
    const s = await activeSession(ctx, DEVICE_CODE, now);

    if (s) {
      const owner = s.patientId === patient?._id;
      if (s.purpose === "recuperar" && s.status === "esperando_huella") {
        if (!owner) return msg(3, "HUELLA NO", "COINCIDE", "Intenta otra vez");
        await ctx.db.patch("deviceSessions", s._id, {
          status: "verificado",
          active: false,
          expiresAt: now + 5 * 60_000,
        });
        return msg(2, "IDENTIDAD", "VERIFICADA", "Crea tu nueva clave", "en la web");
      }
      if (s.purpose === "dia" && owner) {
        if (s.status === "token") return msg(1, "Primero escribe", "el token en tu", "celular");
        if (s.status === "esperando_huella") {
          const r = await remainingToday(ctx, s.patientId, now);
          await ctx.db.patch("deviceSessions", s._id, { active: false, status: "listo" });
          if (!r.ok) return msg(3, "AVISO", ...wrap(r.error));
          return await planDispense(ctx, patient, r.date, [...r.doses], "dia");
        }
      }
      if (!owner) return msg(3, "DISPENSADOR OCUPADO", "Hay una sesion", "en curso.", "Espera tu turno");
      return msg(1, "Sigue las", "instrucciones");
    }

    // Sin sesión: modo rápido
    if (!patient) return msg(3, "HUELLA NO", "REGISTRADA", "Registrala desde", "la web");
    if (!patient.active || patient.role !== "paciente") return msg(3, "USUARIO", "INACTIVO");
    const r = await dueNow(ctx, patient._id, now);
    if (!r.ok) return msg(3, firstName(patient.name).toUpperCase(), ...wrap(r.error));
    return await planDispense(ctx, patient, r.date, [...r.doses], "rapido");
  },
});

/** Parte un texto en líneas de 21 caracteres para la OLED (máximo 3). */
function wrap(text: string): string[] {
  const words = oled(text, 200).split(" ");
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    if ((cur + " " + w).trim().length > 21) {
      lines.push(cur);
      cur = w;
    } else cur = (cur + " " + w).trim();
  }
  if (cur) lines.push(cur);
  return lines.slice(0, 3);
}

async function planDispense(
  ctx: MutationCtx,
  patient: Doc<"users">,
  date: string,
  doses: Dose[],
  mode: "rapido" | "dia" | "sin_huella",
) {
  const recent = await ctx.db
    .query("dispenses")
    .withIndex("by_patient", (q) => q.eq("patientId", patient._id))
    .order("desc")
    .first();
  if (recent && recent.status === "pending" && Date.now() - recent._creationTime < 90_000) {
    return { action: "message" as const, lines: screen("ENTREGA EN", "PROCESO", "Espera un momento"), beep: 1 };
  }

  const mods = await moduleRows(ctx);
  const byMed = new Map<Id<"medications">, Dose[]>();
  for (const d of doses) byMed.set(d.medicationId, [...(byMed.get(d.medicationId) ?? []), d]);

  const items: Doc<"dispenses">["items"] = [];
  const missing: string[] = [];
  for (const [medicationId, ds] of byMed) {
    const med = await ctx.db.get("medications", medicationId);
    const mod = mods.find((m) => m.medicationId === medicationId);
    const count = ds.reduce((a, d) => a + d.qty, 0);
    if (!med || !mod || mod.pills < count) {
      missing.push(med?.name ?? "?");
      continue;
    }
    items.push({
      medicationId,
      module: mod.number,
      count,
      doses: ds.map((d) => ({ key: d.key, hour: d.hour, qty: d.qty })),
    });
  }
  const name = firstName(patient.name).toUpperCase();
  if (items.length === 0) {
    return {
      action: "message" as const,
      lines: screen("SIN STOCK", name, missing[0] ?? "", "Avisa a tu medico"),
      beep: 3,
    };
  }
  const dispenseId = await ctx.db.insert("dispenses", {
    deviceCode: DEVICE_CODE,
    patientId: patient._id,
    mode,
    items,
    date,
    status: "pending",
  });
  const counts = MODULES.map((n) => items.filter((i) => i.module === n).reduce((a, i) => a + i.count, 0));
  const total = counts.reduce((a, b) => a + b, 0);
  return {
    action: "dispense" as const,
    dispenseId,
    counts,
    lines: screen(
      mode === "rapido" ? "MODO RAPIDO" : mode === "dia" ? "DOSIS DEL DIA" : "SIN HUELLA (EXCEP.)",
      name,
      `Entregando ${total} pastilla${total === 1 ? "" : "s"}`,
      missing.length ? `Sin stock: ${missing[0]}` : "",
    ),
  };
}

// ---------------------------------------------------------------------------
// dispenseResult: el Mega terminó de mover los servos
// ---------------------------------------------------------------------------
export const dispenseResult = mutation({
  args: {
    key: v.string(),
    dispenseId: v.id("dispenses"),
    delivered: v.array(v.number()), // pastillas que salieron por módulo
    positions: v.array(v.number()), // posición de cada servo (0 = lleno, 7 = vacío)
  },
  returns: v.object({ lines: vLines }),
  handler: async (ctx, { key, dispenseId, delivered, positions }) => {
    checkKey(key);
    const d = await ctx.db.get("dispenses", dispenseId);
    if (!d) fail("NOT_FOUND", "Entrega no encontrada.");
    const patient = await ctx.db.get("users", d.patientId);
    const name = firstName(patient?.name ?? "").toUpperCase();
    if (d.status !== "pending") return { lines: screen("ENTREGA COMPLETA", name) };

    const now = Date.now();
    let allOk = true;
    for (const item of d.items) {
      const got = delivered[item.module - 1] ?? 0;
      if (got < item.count) {
        allOk = false;
        continue;
      }
      for (const dose of item.doses) {
        const exists = await ctx.db
          .query("intakes")
          .withIndex("by_patient_key", (q) => q.eq("patientId", d.patientId).eq("key", dose.key))
          .first();
        if (exists) continue;
        await ctx.db.insert("intakes", {
          patientId: d.patientId,
          date: d.date,
          hour: dose.hour,
          medicationId: item.medicationId,
          qty: dose.qty,
          key: dose.key,
          takenAt: now,
          mode: d.mode,
          dispenseId: d._id,
        });
      }
    }
    await syncPills(ctx, positions);
    await ctx.db.patch("dispenses", d._id, { status: allOk ? "done" : "failed", finishedAt: now });
    return {
      lines: allOk
        ? screen("ENTREGA COMPLETA", name, "Retira tus pastillas", "Que te mejores")
        : screen("ENTREGA PARCIAL", name, "Modulo vacio", "Avisa a tu medico"),
    };
  },
});

/** La posición del servo es la verdad física: pastillas = 7 - posición. */
async function syncPills(ctx: MutationCtx, positions: number[]) {
  const mods = await moduleRows(ctx);
  for (const m of mods) {
    const pos = positions[m.number - 1];
    if (pos === undefined || pos < 0 || pos > MODULE_CAPACITY) continue;
    // Tras "Preparar recarga" el servo está en 0° pero el módulo sigue vacío
    // hasta que el admin confirma "Ya recargué".
    if (pos === 0 && m.prepared) continue;
    const pills = m.medicationId ? MODULE_CAPACITY - pos : 0;
    const patch: { pills?: number; prepared?: boolean } = {};
    if (pills !== m.pills) patch.pills = pills;
    if (pos > 0 && m.prepared) patch.prepared = false;
    if (Object.keys(patch).length) await ctx.db.patch("modules", m._id, patch);
  }
}

// ---------------------------------------------------------------------------
// commandResult: respuesta a "home", "enroll" o "delete_finger"
// ---------------------------------------------------------------------------
export const commandResult = mutation({
  args: {
    key: v.string(),
    commandId: v.id("deviceCommands"),
    ok: v.boolean(),
    info: v.optional(v.string()), // enroll: TIMEOUT | NOMATCH | STORE | DUP:<id>
    fingerId: v.optional(v.number()),
    positions: v.optional(v.array(v.number())),
  },
  returns: v.object({ lines: vLines }),
  handler: async (ctx, { key, commandId, ok, info, fingerId, positions }) => {
    checkKey(key);
    const c = await ctx.db.get("deviceCommands", commandId);
    if (!c) return { lines: [] };
    if (c.status === "done" || c.status === "failed") return { lines: [] };
    if (positions) await syncPills(ctx, positions);

    if (c.kind === "home") {
      await ctx.db.patch("deviceCommands", c._id, { status: ok ? "done" : "failed", result: info });
      if (!ok) return { lines: screen("RECARGA", "El servo no", "respondio") };
      const targets = c.module ? [c.module] : [...MODULES];
      const mods = await moduleRows(ctx);
      for (const m of mods) {
        if (!targets.includes(m.number)) continue;
        // Vacío y en 0°: listo para cargar a mano
        await ctx.db.patch("modules", m._id, { prepared: true, pills: 0 });
      }
      return {
        lines: screen(
          "LISTO PARA CARGAR",
          c.module ? `Modulo ${c.module}` : "Todos los modulos",
          "Coloca las pastillas",
          "y confirma en la web",
        ),
      };
    }
    if (c.kind !== "enroll") {
      await ctx.db.patch("deviceCommands", c._id, { status: ok ? "done" : "failed", result: info });
      return { lines: [] };
    }

    const s = c.sessionId ? await ctx.db.get("deviceSessions", c.sessionId) : null;
    const patient = s ? await ctx.db.get("users", s.patientId) : null;
    const finish = async (status: "listo" | "cancelado", message: string) => {
      if (s) await ctx.db.patch("deviceSessions", s._id, { active: false, status, message });
    };

    if (ok && patient) {
      await ctx.db.patch("users", patient._id, { fingerId: fingerId ?? c.fingerId });
      await ctx.db.patch("deviceCommands", c._id, { status: "done", result: "OK" });
      await finish("listo", "Huella registrada.");
      return { lines: screen("HUELLA GUARDADA", firstName(patient.name).toUpperCase(), "Ya puedes recoger", "tus pastillas") };
    }

    // La huella ya estaba en el sensor
    if (info?.startsWith("DUP:") && patient) {
      const existing = Number(info.slice(4));
      const owner = await ctx.db.query("users").withIndex("by_fingerId", (q) => q.eq("fingerId", existing)).first();
      if (!owner || owner._id === patient._id) {
        // Quedó de una prueba anterior: se adopta para este paciente.
        await ctx.db.patch("users", patient._id, { fingerId: existing });
        await ctx.db.patch("deviceCommands", c._id, { status: "done", result: info });
        await finish("listo", "Huella registrada.");
        return { lines: screen("HUELLA GUARDADA", firstName(patient.name).toUpperCase(), "Ya puedes recoger", "tus pastillas") };
      }
      await ctx.db.patch("deviceCommands", c._id, { status: "failed", result: info });
      await finish("cancelado", "Esa huella ya está registrada a nombre de otra persona.");
      return { lines: screen("HUELLA YA", "REGISTRADA", "por otra persona") };
    }

    const why =
      info === "TIMEOUT"
        ? "No se detectó el dedo a tiempo. Intenta otra vez."
        : info === "NOMATCH"
          ? "Las dos lecturas no coincidieron. Intenta otra vez y apoya el dedo igual."
          : "El sensor no pudo guardar la huella. Intenta otra vez.";
    await ctx.db.patch("deviceCommands", c._id, { status: "failed", result: info ?? "ERROR" });
    await finish("cancelado", why);
    return { lines: screen("REGISTRO FALLIDO", ...wrap(why)) };
  },
});

// ---------------------------------------------------------------------------
// Respaldo sin internet
// ---------------------------------------------------------------------------
/**
 * Lo que queda de hoy para cada huella, para que el ESP32 pueda entregar en
 * modo rápido si se cae el internet. Formato compacto:
 * i = [[fingerId, hora, módulo, cantidad, "clave"], ...]
 */
export const snapshot = query({
  args: { key: v.string() },
  returns: v.object({
    date: v.string(),
    t: v.number(),
    i: v.array(v.array(v.union(v.number(), v.string()))),
  }),
  handler: async (ctx, { key }) => {
    checkKey(key);
    const now = Date.now();
    const { date } = lima(now);
    const mods = await moduleRows(ctx);
    const patients = await ctx.db.query("users").withIndex("by_role", (q) => q.eq("role", "paciente")).take(500);
    const i: Array<Array<number | string>> = [];
    for (const p of patients) {
      if (!p.active || p.fingerId === undefined) continue;
      const doses = await dosesFor(ctx, p._id, date);
      const taken = await takenKeys(ctx, p._id, date);
      for (const d of doses) {
        if (taken.has(d.key)) continue;
        const mod = mods.find((m) => m.medicationId === d.medicationId);
        if (!mod) continue;
        i.push([p.fingerId, d.hour, mod.number, d.qty, d.key]);
      }
    }
    return { date, t: now, i };
  },
});

export const syncOffline = mutation({
  args: {
    key: v.string(),
    events: v.array(
      v.object({
        f: v.number(), // fingerId
        ts: v.number(), // epoch ms
        k: v.array(v.string()), // claves entregadas
        p: v.optional(v.array(v.number())), // posiciones de los servos
      }),
    ),
  },
  returns: v.object({ saved: v.number() }),
  handler: async (ctx, { key, events }) => {
    checkKey(key);
    let saved = 0;
    let lastPositions: number[] | undefined;
    for (const e of events.slice(0, 100)) {
      if (e.p) lastPositions = e.p;
      const p = await ctx.db.query("users").withIndex("by_fingerId", (q) => q.eq("fingerId", e.f)).first();
      if (!p) continue;
      for (const k of e.k) {
        const [date, hourS, medId] = k.split("|");
        const medicationId = ctx.db.normalizeId("medications", medId ?? "");
        if (!date || !medicationId) continue;
        const exists = await ctx.db
          .query("intakes")
          .withIndex("by_patient_key", (q) => q.eq("patientId", p._id).eq("key", k))
          .first();
        if (exists) continue;
        const dose = (await dosesFor(ctx, p._id, date)).find((d) => d.key === k);
        await ctx.db.insert("intakes", {
          patientId: p._id,
          date,
          hour: Number(hourS),
          medicationId,
          qty: dose?.qty ?? 1,
          key: k,
          takenAt: e.ts,
          mode: "offline",
        });
        saved++;
      }
    }
    if (lastPositions) await syncPills(ctx, lastPositions);
    return { saved };
  },
});

