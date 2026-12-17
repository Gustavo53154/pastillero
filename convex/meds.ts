import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { DEVICE_CODE, MODULES, MODULE_CAPACITY, fail, moduleRows, requireRole } from "./lib";

const vMed = v.object({
  id: v.id("medications"),
  module: v.number(),
  slot: v.number(),
  name: v.string(),
  available: v.boolean(), // está cargado en su módulo y quedan pastillas
  loaded: v.boolean(), // está cargado en su módulo (aunque quede 0)
});

/** Catálogo completo; los disponibles primero (para el menú del médico). */
export const catalog = query({
  args: {},
  returns: v.array(vMed),
  handler: async (ctx) => {
    await requireRole(ctx, "admin", "medico");
    const mods = await moduleRows(ctx);
    const meds = await ctx.db.query("medications").withIndex("by_module_slot").take(100);
    const rows = meds.map((m) => {
      const mod = mods.find((x) => x.number === m.module);
      const loaded = !!mod && mod.medicationId === m._id;
      return {
        id: m._id,
        module: m.module,
        slot: m.slot,
        name: m.name,
        loaded,
        available: loaded && (mod?.pills ?? 0) > 0,
      };
    });
    return rows.sort(
      (a, b) => Number(b.loaded) - Number(a.loaded) || a.module - b.module || a.slot - b.slot,
    );
  },
});

export const inventory = query({
  args: {},
  returns: v.object({
    capacity: v.number(),
    modules: v.array(
      v.object({
        number: v.number(),
        pills: v.number(),
        medicationId: v.union(v.id("medications"), v.null()),
        medicationName: v.union(v.string(), v.null()),
        prepared: v.boolean(),
        options: v.array(v.object({ id: v.id("medications"), slot: v.number(), name: v.string() })),
      }),
    ),
    lastRefill: v.union(v.null(), v.object({ at: v.number(), byName: v.string(), modules: v.array(v.number()) })),
    homing: v.boolean(), // hay un "Preparar recarga" esperando al dispositivo
    homeFailed: v.union(v.string(), v.null()),
  }),
  handler: async (ctx) => {
    await requireRole(ctx, "admin", "medico");
    const mods = await moduleRows(ctx);
    const meds = await ctx.db.query("medications").withIndex("by_module_slot").take(100);
    const last = await ctx.db.query("refills").order("desc").first();
    const waiting = [
      ...(await ctx.db
        .query("deviceCommands")
        .withIndex("by_device_status", (q) => q.eq("deviceCode", DEVICE_CODE).eq("status", "pending"))
        .take(20)),
      ...(await ctx.db
        .query("deviceCommands")
        .withIndex("by_device_status", (q) => q.eq("deviceCode", DEVICE_CODE).eq("status", "sent"))
        .take(20)),
    ];
    const lastFailed = await ctx.db
      .query("deviceCommands")
      .withIndex("by_device_status", (q) => q.eq("deviceCode", DEVICE_CODE).eq("status", "failed"))
      .order("desc")
      .first();
    return {
      capacity: MODULE_CAPACITY,
      modules: MODULES.map((n) => {
        const mod = mods.find((m) => m.number === n);
        const med = meds.find((m) => m._id === mod?.medicationId);
        return {
          number: n,
          pills: mod?.pills ?? 0,
          medicationId: mod?.medicationId ?? null,
          medicationName: med?.name ?? null,
          prepared: mod?.prepared ?? false,
          options: meds.filter((m) => m.module === n).map((m) => ({ id: m._id, slot: m.slot, name: m.name })),
        };
      }),
      lastRefill: last ? { at: last.at, byName: last.byName, modules: last.modules } : null,
      homing: waiting.some((c) => c.kind === "home"),
      homeFailed:
        lastFailed?.kind === "home" && Date.now() - lastFailed._creationTime < 10 * 60_000
          ? (lastFailed.result ?? "El dispensador no respondió.")
          : null,
    };
  },
});

/** Admin: qué medicamento del catálogo está físicamente en el módulo. */
export const setLoaded = mutation({
  args: { module: v.number(), medicationId: v.union(v.id("medications"), v.null()) },
  returns: v.null(),
  handler: async (ctx, { module, medicationId }) => {
    await requireRole(ctx, "admin");
    const mod = (await moduleRows(ctx)).find((m) => m.number === module);
    if (!mod) fail("NOT_FOUND", "Módulo no encontrado.");
    if (medicationId) {
      const med = await ctx.db.get("medications", medicationId);
      if (!med || med.module !== module) fail("BAD_MED", "Ese medicamento no pertenece a este módulo.");
    }
    if (mod.medicationId !== medicationId) {
      // Medicamento distinto: lo que quedaba ya no cuenta hasta recargar.
      await ctx.db.patch("modules", mod._id, { medicationId, pills: 0 });
    }
    return null;
  },
});

export const rename = mutation({
  args: { medicationId: v.id("medications"), name: v.string() },
  returns: v.null(),
  handler: async (ctx, { medicationId, name }) => {
    await requireRole(ctx, "admin");
    const n = name.trim();
    if (n.length < 2 || n.length > 40) fail("BAD_NAME", "El nombre debe tener entre 2 y 40 caracteres.");
    await ctx.db.patch("medications", medicationId, { name: n });
    return null;
  },
});

/**
 * Admin, paso 1 de la recarga: el dispositivo lleva el servo a 0° para cargar
 * las pastillas a mano. Cuando confirma, el módulo queda "listo para cargar".
 */
export const prepareRefill = mutation({
  args: { module: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, { module }) => {
    await requireRole(ctx, "admin");
    if (module !== undefined && !MODULES.includes(module as 1 | 2 | 3)) fail("NOT_FOUND", "Módulo no encontrado.");
    await ctx.db.insert("deviceCommands", {
      deviceCode: DEVICE_CODE,
      kind: "home",
      module: module ?? 0,
      status: "pending",
    });
    return null;
  },
});

/**
 * Admin, paso 2: "Ya recargué". Deja en 7 pastillas los módulos que ya están
 * en 0° (preparados). Con `module` solo ese; sin él, todos los preparados.
 */
export const refill = mutation({
  args: { module: v.optional(v.number()) },
  returns: v.array(v.number()),
  handler: async (ctx, { module }) => {
    const me = await requireRole(ctx, "admin");
    const mods = await moduleRows(ctx);
    const targets = mods.filter((m) => (module ? m.number === module : true) && m.prepared && m.medicationId);
    if (targets.length === 0) {
      fail(
        "NOT_PREPARED",
        "Primero presiona \"Preparar recarga\" y espera a que el dispensador lleve el servo a 0°. Luego coloca las pastillas.",
      );
    }
    for (const m of targets) {
      await ctx.db.patch("modules", m._id, { pills: MODULE_CAPACITY, prepared: false });
    }
    const numbers = targets.map((m) => m.number);
    await ctx.db.insert("refills", { at: Date.now(), byUserId: me._id, byName: me.name, modules: numbers });
    return numbers;
  },
});
