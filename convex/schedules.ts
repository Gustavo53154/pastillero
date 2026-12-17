import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { doseHours, fail, isDate, lima, requirePatientAccess } from "./lib";

export const forPatient = query({
  args: { patientId: v.id("users") },
  returns: v.array(
    v.object({
      id: v.id("schedules"),
      medicationId: v.id("medications"),
      medicationName: v.string(),
      module: v.number(),
      timesPerDay: v.number(),
      hours: v.array(v.number()),
      qty: v.number(),
      fromDate: v.string(),
      untilDate: v.union(v.string(), v.null()),
      state: v.union(v.literal("vigente"), v.literal("futura"), v.literal("reemplazada"), v.literal("terminada")),
    }),
  ),
  handler: async (ctx, { patientId }) => {
    await requirePatientAccess(ctx, patientId);
    const today = lima().date;
    const rows = await ctx.db
      .query("schedules")
      .withIndex("by_patient", (q) => q.eq("patientId", patientId))
      .take(200);
    // Por medicamento, la fila vigente es la de fromDate más reciente que ya empezó.
    const current = new Map<string, string>();
    for (const s of rows) {
      if (s.fromDate > today) continue;
      const curId = current.get(s.medicationId);
      const cur = curId ? rows.find((r) => r._id === curId)! : null;
      if (!cur || s.fromDate > cur.fromDate || (s.fromDate === cur.fromDate && s._creationTime > cur._creationTime)) {
        current.set(s.medicationId, s._id);
      }
    }
    const out = [];
    for (const s of rows) {
      const med = await ctx.db.get("medications", s.medicationId);
      let state: "vigente" | "futura" | "reemplazada" | "terminada";
      if (s.fromDate > today) state = "futura";
      else if (current.get(s.medicationId) !== s._id) state = "reemplazada";
      else if (s.untilDate && s.untilDate < today) state = "terminada";
      else state = "vigente";
      out.push({
        id: s._id,
        medicationId: s.medicationId,
        medicationName: med?.name ?? "?",
        module: med?.module ?? 0,
        timesPerDay: s.timesPerDay,
        hours: doseHours(s.timesPerDay),
        qty: s.qty,
        fromDate: s.fromDate,
        untilDate: s.untilDate ?? null,
        state,
      });
    }
    return out.sort((a, b) => a.medicationName.localeCompare(b.medicationName) || a.fromDate.localeCompare(b.fromDate));
  },
});

export const add = mutation({
  args: {
    patientId: v.id("users"),
    medicationId: v.id("medications"),
    timesPerDay: v.number(),
    qty: v.number(),
    fromDate: v.string(),
    untilDate: v.optional(v.string()),
  },
  returns: v.id("schedules"),
  handler: async (ctx, a) => {
    const { me } = await requirePatientAccess(ctx, a.patientId);
    if (![1, 2, 3].includes(a.timesPerDay)) fail("BAD_INPUT", "Elige 1, 2 o 3 tomas al día.");
    if (!Number.isInteger(a.qty) || a.qty < 1 || a.qty > 4) fail("BAD_INPUT", "Pastillas por toma: de 1 a 4.");
    if (!isDate(a.fromDate)) fail("BAD_INPUT", "Fecha de inicio inválida.");
    if (a.untilDate !== undefined && (!isDate(a.untilDate) || a.untilDate < a.fromDate)) {
      fail("BAD_INPUT", "La fecha final debe ser igual o posterior a la de inicio.");
    }
    if (a.fromDate < lima().date) fail("BAD_INPUT", "La fecha de inicio no puede ser anterior a hoy.");
    const med = await ctx.db.get("medications", a.medicationId);
    if (!med) fail("NOT_FOUND", "Medicamento no encontrado.");
    const mod = await ctx.db.query("modules").withIndex("by_number", (q) => q.eq("number", med.module)).unique();
    if (!mod || mod.medicationId !== med._id) {
      fail("NOT_LOADED", "Ese medicamento no está cargado en el dispensador. Pide al admin que lo cargue.");
    }
    return await ctx.db.insert("schedules", {
      patientId: a.patientId,
      medicationId: a.medicationId,
      timesPerDay: a.timesPerDay,
      qty: a.qty,
      fromDate: a.fromDate,
      untilDate: a.untilDate,
      createdBy: me._id,
    });
  },
});

export const remove = mutation({
  args: { scheduleId: v.id("schedules") },
  returns: v.null(),
  handler: async (ctx, { scheduleId }) => {
    const s = await ctx.db.get("schedules", scheduleId);
    if (!s) return null;
    await requirePatientAccess(ctx, s.patientId);
    await ctx.db.delete("schedules", scheduleId);
    return null;
  },
});
