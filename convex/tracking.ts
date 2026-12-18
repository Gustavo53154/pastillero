import { v } from "convex/values";
import { query } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import {
  DEVICE_ONLINE_MS,
  addDays,
  currentUser,
  dosesFor,
  getDevice,
  lima,
  moduleRows,
  requireRole,
  slotName,
  takenKeys,
} from "./lib";

async function dayStats(ctx: QueryCtx, patientId: Id<"users">, date: string, upToHour: number | null) {
  const all = await dosesFor(ctx, patientId, date);
  const taken = await takenKeys(ctx, patientId, date);
  const due = upToHour === null ? all : all.filter((d) => d.hour <= upToHour);
  return {
    date,
    total: all.length,
    due: due.length,
    taken: all.filter((d) => taken.has(d.key)).length,
    dueTaken: due.filter((d) => taken.has(d.key)).length,
  };
}

async function week(ctx: QueryCtx, patientId: Id<"users">, today: string) {
  const days = [];
  let due = 0;
  let taken = 0;
  for (let n = -7; n <= -1; n++) {
    const s = await dayStats(ctx, patientId, addDays(today, n), null);
    due += s.due;
    taken += s.dueTaken;
    days.push({ date: s.date, total: s.total, taken: s.taken });
  }
  return { pct: due ? Math.round((taken * 100) / due) : null, days };
}

const vDay = v.object({ date: v.string(), total: v.number(), taken: v.number() });

export const deviceStatus = query({
  args: {},
  returns: v.object({
    online: v.boolean(),
    lastSeenAt: v.union(v.number(), v.null()),
    temp: v.union(v.number(), v.null()),
    hum: v.union(v.number(), v.null()),
    rssi: v.union(v.number(), v.null()),
    fw: v.union(v.string(), v.null()),
    fpCount: v.union(v.number(), v.null()),
    fingerDisabled: v.boolean(),
  }),
  handler: async (ctx) => {
    const me = await currentUser(ctx);
    const d = await getDevice(ctx);
    const online = !!d && Date.now() - d.lastSeenAt < DEVICE_ONLINE_MS;
    const admin = me?.role === "admin";
    return {
      online,
      lastSeenAt: d?.lastSeenAt ?? null,
      temp: admin ? (d?.temp ?? null) : null,
      hum: admin ? (d?.hum ?? null) : null,
      rssi: admin ? (d?.rssi ?? null) : null,
      fw: admin ? (d?.fw ?? null) : null,
      fpCount: admin ? (d?.fpCount ?? null) : null,
      fingerDisabled: d?.fingerDisabled ?? false,
    };
  },
});

/** Paciente: dosis de hoy por turno. */
export const myToday = query({
  args: {},
  returns: v.object({
    date: v.string(),
    hour: v.number(),
    minute: v.number(),
    slots: v.array(
      v.object({
        hour: v.number(),
        label: v.string(),
        state: v.union(v.literal("tomada"), v.literal("pendiente"), v.literal("proxima")),
        items: v.array(v.object({ name: v.string(), qty: v.number(), taken: v.boolean() })),
      }),
    ),
    remaining: v.number(),
  }),
  handler: async (ctx) => {
    const me = await requireRole(ctx, "paciente");
    const now = lima();
    const all = await dosesFor(ctx, me._id, now.date);
    const taken = await takenKeys(ctx, me._id, now.date);
    const hours = [...new Set(all.map((d) => d.hour))];
    const slots = [];
    for (const h of hours) {
      const ds = all.filter((d) => d.hour === h);
      const items = [];
      for (const d of ds) {
        const med = await ctx.db.get("medications", d.medicationId);
        items.push({ name: med?.name ?? "?", qty: d.qty, taken: taken.has(d.key) });
      }
      const allTaken = items.every((i) => i.taken);
      slots.push({
        hour: h,
        label: slotName(h),
        state: allTaken ? ("tomada" as const) : h <= now.hour ? ("pendiente" as const) : ("proxima" as const),
        items,
      });
    }
    return {
      date: now.date,
      hour: now.hour,
      minute: now.minute,
      slots,
      remaining: all.filter((d) => !taken.has(d.key)).length,
    };
  },
});

export const myHistory = query({
  args: {},
  returns: v.object({ pct: v.union(v.number(), v.null()), days: v.array(vDay) }),
  handler: async (ctx) => {
    const me = await requireRole(ctx, "paciente");
    return await week(ctx, me._id, lima().date);
  },
});

/** Médico: seguimiento de sus pacientes (el admin ve a todos). */
export const doctorOverview = query({
  args: {},
  returns: v.object({
    lowStock: v.array(v.object({ module: v.number(), name: v.string(), pills: v.number() })),
    patients: v.array(
      v.object({
        id: v.id("users"),
        name: v.string(),
        dni: v.string(),
        hasFinger: v.boolean(),
        mustChangePassword: v.boolean(),
        week: v.object({ pct: v.union(v.number(), v.null()), days: v.array(vDay) }),
        today: v.object({ total: v.number(), taken: v.number(), due: v.number(), dueTaken: v.number() }),
        lastIntakeAt: v.union(v.number(), v.null()),
      }),
    ),
  }),
  handler: async (ctx) => {
    const me = await requireRole(ctx, "medico", "admin");
    const now = lima();
    const patients =
      me.role === "medico"
        ? await ctx.db.query("users").withIndex("by_doctor", (q) => q.eq("doctorId", me._id)).take(300)
        : await ctx.db.query("users").withIndex("by_role", (q) => q.eq("role", "paciente")).take(300);
    const out = [];
    for (const p of patients) {
      if (!p.active || p.role !== "paciente") continue;
      const t = await dayStats(ctx, p._id, now.date, now.hour);
      const last = await ctx.db
        .query("intakes")
        .withIndex("by_patient_date", (q) => q.eq("patientId", p._id))
        .order("desc")
        .first();
      out.push({
        id: p._id,
        name: p.name,
        dni: p.dni,
        hasFinger: p.fingerId !== undefined,
        mustChangePassword: p.mustChangePassword,
        week: await week(ctx, p._id, now.date),
        today: { total: t.total, taken: t.taken, due: t.due, dueTaken: t.dueTaken },
        lastIntakeAt: last?.takenAt ?? null,
      });
    }
    const mods = await moduleRows(ctx);
    const lowStock = [];
    for (const m of mods) {
      if (!m.medicationId || m.pills > 2) continue;
      const med = await ctx.db.get("medications", m.medicationId);
      lowStock.push({ module: m.number, name: med?.name ?? "?", pills: m.pills });
    }
    return { lowStock, patients: out };
  },
});
