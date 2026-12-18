import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import type { MutationCtx } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import {
  DEVICE_CODE,
  DEVICE_ONLINE_MS,
  FINGER_MAX_ID,
  TOKEN_TTL_MS,
  activeSession,
  currentUser,
  fail,
  getDevice,
  passwordError,
  randomToken,
  remainingToday,
  requireRole,
  setPassword,
} from "./lib";
import { vPurpose, vSessionStatus } from "./schema";

/** Comprueba que el dispensador esté conectado y libre. */
async function deviceFree(ctx: MutationCtx, patientId: Doc<"users">["_id"] | null) {
  const now = Date.now();
  const d = await getDevice(ctx);
  if (!d || now - d.lastSeenAt > DEVICE_ONLINE_MS) {
    fail("DEVICE_OFFLINE", "El dispensador no está conectado. Intenta en unos minutos.");
  }
  // Cierra las sesiones vencidas que el dispositivo aún no limpió.
  const stale = await ctx.db
    .query("deviceSessions")
    .withIndex("by_device_active", (q) => q.eq("deviceCode", DEVICE_CODE).eq("active", true))
    .take(10);
  for (const s of stale) {
    if (s.expiresAt <= now) {
      await ctx.db.patch("deviceSessions", s._id, { active: false, status: "expirado", message: "El tiempo terminó." });
    }
  }
  const cur = await activeSession(ctx, DEVICE_CODE, now);
  if (cur) {
    if (patientId && cur.patientId === patientId) {
      // El mismo paciente empieza otra vez: se reemplaza su sesión anterior.
      await ctx.db.patch("deviceSessions", cur._id, { active: false, status: "cancelado", message: "Reemplazada por una nueva." });
      return;
    }
    const secs = Math.ceil((cur.expiresAt - now) / 1000);
    fail("DEVICE_BUSY", `El dispensador está en uso. Intenta en ${secs} s.`);
  }
}

/**
 * Paciente: pide un token para retirar todas las dosis del día ("dia") o para
 * registrar su huella ("registro"). El token aparece en la OLED.
 */
export const start = mutation({
  args: { purpose: v.union(v.literal("dia"), v.literal("registro")) },
  returns: v.id("deviceSessions"),
  handler: async (ctx, { purpose }) => {
    const me = await requireRole(ctx, "paciente");
    if (me.mustChangePassword) fail("MUST_CHANGE", "Primero cambia tu contraseña.");
    const fingerOff = !!(await getDevice(ctx))?.fingerDisabled;
    if (purpose === "dia") {
      if (me.fingerId === undefined && !fingerOff) fail("NO_FINGER", "Primero registra tu huella.");
      const r = await remainingToday(ctx, me._id);
      if (!r.ok) fail("NO_DOSES", r.error);
    } else if (fingerOff) {
      fail("FINGER_OFF", "El huellero está deshabilitado por el momento. No se puede registrar huellas.");
    } else if (me.fingerId !== undefined) {
      fail("HAS_FINGER", "Ya tienes una huella registrada. Si necesitas cambiarla, pide al admin que la borre.");
    }
    await deviceFree(ctx, me._id);
    return await ctx.db.insert("deviceSessions", {
      deviceCode: DEVICE_CODE,
      patientId: me._id,
      purpose,
      status: "token",
      active: true,
      token: randomToken(),
      tries: 0,
      expiresAt: Date.now() + TOKEN_TTL_MS,
    });
  },
});

/** Posición libre en el sensor para una huella nueva. */
async function freeFingerId(ctx: MutationCtx): Promise<number> {
  const pending = await ctx.db
    .query("deviceSessions")
    .withIndex("by_device_active", (q) => q.eq("deviceCode", DEVICE_CODE).eq("active", true))
    .take(10);
  const reserved = new Set(pending.map((s) => s.fingerId).filter((x) => x !== undefined));
  for (let id = 1; id <= FINGER_MAX_ID; id++) {
    if (reserved.has(id)) continue;
    const used = await ctx.db
      .query("users")
      .withIndex("by_fingerId", (q) => q.eq("fingerId", id))
      .first();
    if (!used) return id;
  }
  fail("SENSOR_FULL", "El sensor de huellas está lleno.");
}

export const submitToken = mutation({
  args: { sessionId: v.id("deviceSessions"), token: v.string() },
  returns: v.object({ ok: v.boolean(), message: v.string() }),
  handler: async (ctx, { sessionId, token }) => {
    const me = await requireRole(ctx, "paciente");
    const s = await ctx.db.get("deviceSessions", sessionId);
    const now = Date.now();
    if (!s || s.patientId !== me._id) fail("NOT_FOUND", "Sesión no encontrada.");
    if (!s.active || s.expiresAt <= now) fail("EXPIRED", "El token expiró. Pide uno nuevo.");
    if (s.status !== "token") return { ok: true, message: "El token ya fue validado." };
    if (token.trim() !== s.token) {
      const tries = s.tries + 1;
      if (tries >= 3) {
        await ctx.db.patch("deviceSessions", s._id, {
          tries,
          active: false,
          status: "cancelado",
          message: "Demasiados intentos. Pide un token nuevo.",
        });
        return { ok: false, message: "Demasiados intentos. Pide un token nuevo." };
      }
      await ctx.db.patch("deviceSessions", s._id, { tries });
      return { ok: false, message: `Token incorrecto. Te quedan ${3 - tries} intentos.` };
    }
    if (s.purpose === "dia" && (await getDevice(ctx))?.fingerDisabled) {
      // Excepcional: el huellero está deshabilitado; el token habilita la entrega sin huella.
      await ctx.db.patch("deviceSessions", s._id, {
        status: "sin_huella",
        expiresAt: Math.max(s.expiresAt, now + 60_000),
      });
      return { ok: true, message: "Token correcto. El huellero está deshabilitado: el dispensador entregará tus pastillas sin huella." };
    }
    if (s.purpose === "dia") {
      await ctx.db.patch("deviceSessions", s._id, {
        status: "esperando_huella",
        expiresAt: Math.max(s.expiresAt, now + 60_000),
      });
      return { ok: true, message: "Token correcto. Coloca tu huella en el dispensador." };
    }
    // registro: se reserva una posición del sensor y se manda al dispositivo
    const fingerId = await freeFingerId(ctx);
    await ctx.db.patch("deviceSessions", s._id, {
      status: "enrolando",
      fingerId,
      expiresAt: now + 120_000,
    });
    await ctx.db.insert("deviceCommands", {
      deviceCode: DEVICE_CODE,
      kind: "enroll",
      fingerId,
      sessionId: s._id,
      status: "pending",
    });
    return { ok: true, message: "Token correcto. Sigue las instrucciones de la pantalla del dispensador." };
  },
});

/** Admin: activa o desactiva el modo excepcional "sin huella" (el huellero falla). */
export const setFingerDisabled = mutation({
  args: { disabled: v.boolean() },
  returns: v.null(),
  handler: async (ctx, { disabled }) => {
    await requireRole(ctx, "admin");
    const d = await getDevice(ctx);
    if (d) await ctx.db.patch("devices", d._id, { fingerDisabled: disabled });
    else await ctx.db.insert("devices", { code: DEVICE_CODE, lastSeenAt: 0, fingerDisabled: disabled });
    return null;
  },
});

export const cancel = mutation({
  args: { sessionId: v.id("deviceSessions") },
  returns: v.null(),
  handler: async (ctx, { sessionId }) => {
    const me = await currentUser(ctx);
    const s = await ctx.db.get("deviceSessions", sessionId);
    if (!me || !s || s.patientId !== me._id || !s.active) return null;
    if (s.status === "enrolando") return null; // el sensor ya está trabajando; termina solo
    await ctx.db.patch("deviceSessions", s._id, { active: false, status: "cancelado", message: "Cancelaste la sesión." });
    return null;
  },
});

const vSessionView = v.union(
  v.null(),
  v.object({
    id: v.id("deviceSessions"),
    purpose: vPurpose,
    status: vSessionStatus,
    active: v.boolean(),
    expiresAt: v.number(),
    tries: v.number(),
    message: v.union(v.string(), v.null()),
  }),
);

/** Última sesión del paciente (sin el token: ese solo se ve en la OLED). */
export const mine = query({
  args: {},
  returns: vSessionView,
  handler: async (ctx) => {
    const me = await requireRole(ctx, "paciente");
    const s = await ctx.db
      .query("deviceSessions")
      .withIndex("by_patient", (q) => q.eq("patientId", me._id))
      .order("desc")
      .first();
    if (!s || s.purpose === "recuperar") return null;
    return {
      id: s._id,
      purpose: s.purpose,
      status: s.status,
      active: s.active,
      expiresAt: s.expiresAt,
      tries: s.tries,
      message: s.message ?? null,
    };
  },
});

// ---------------------------------------------------------------------------
// "Olvidé mi contraseña": el paciente pone su huella en el dispensador
// ---------------------------------------------------------------------------
export const startReset = mutation({
  args: { dni: v.string() },
  returns: v.object({ sessionId: v.id("deviceSessions"), secret: v.string() }),
  handler: async (ctx, { dni }) => {
    const u = await ctx.db
      .query("users")
      .withIndex("by_dni", (q) => q.eq("dni", dni.trim()))
      .first();
    if (!u || !u.active || u.role !== "paciente" || u.fingerId === undefined) {
      fail(
        "RESET_NOT_ALLOWED",
        "Solo los pacientes con huella registrada pueden recuperar su contraseña aquí. Si eres médico o administrador, o aún no registraste tu huella, pide una contraseña temporal al administrador.",
      );
    }
    await deviceFree(ctx, u._id);
    const secret = crypto.randomUUID();
    const sessionId = await ctx.db.insert("deviceSessions", {
      deviceCode: DEVICE_CODE,
      patientId: u._id,
      purpose: "recuperar",
      status: "esperando_huella",
      active: true,
      token: "",
      tries: 0,
      expiresAt: Date.now() + TOKEN_TTL_MS,
      secret,
    });
    return { sessionId, secret };
  },
});

export const resetStatus = query({
  args: { sessionId: v.id("deviceSessions"), secret: v.string() },
  returns: v.union(
    v.null(),
    v.object({ status: vSessionStatus, expiresAt: v.number(), message: v.union(v.string(), v.null()) }),
  ),
  handler: async (ctx, { sessionId, secret }) => {
    const s = await ctx.db.get("deviceSessions", sessionId);
    if (!s || s.purpose !== "recuperar" || s.secret !== secret) return null;
    return { status: s.status, expiresAt: s.expiresAt, message: s.message ?? null };
  },
});

export const completeReset = mutation({
  args: { sessionId: v.id("deviceSessions"), secret: v.string(), newPassword: v.string() },
  returns: v.null(),
  handler: async (ctx, { sessionId, secret, newPassword }) => {
    const s = await ctx.db.get("deviceSessions", sessionId);
    if (!s || s.purpose !== "recuperar" || s.secret !== secret) fail("NOT_FOUND", "Solicitud no encontrada.");
    if (s.status !== "verificado") fail("NOT_VERIFIED", "Primero coloca tu huella en el dispensador.");
    if (s.expiresAt <= Date.now()) fail("EXPIRED", "El tiempo terminó. Empieza otra vez.");
    const err = passwordError(newPassword);
    if (err) fail("WEAK_PASSWORD", err);
    await setPassword(ctx, s.patientId, newPassword);
    await ctx.db.patch("users", s.patientId, { mustChangePassword: false });
    await ctx.db.patch("deviceSessions", s._id, { status: "listo", secret: undefined });
    return null;
  },
});
