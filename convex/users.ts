import { v } from "convex/values";
import { internalMutation, mutation, query } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import {
  DEVICE_CODE,
  createAccount,
  currentUser,
  fail,
  passwordError,
  requireRole,
  setPassword,
  tempPassword,
} from "./lib";

/**
 * Convex Auth lo pide para el registro público, que esta app no ofrece: las
 * cuentas se crean con `createAccount` (admin o médico).
 */
export const createUser = internalMutation({
  args: {
    method: v.object({ name: v.literal("usernamePassword"), profile: v.object({}) }),
  },
  returns: v.id("users"),
  handler: async () => {
    fail("SIGNUP_DISABLED", "El registro está deshabilitado. Pide tu cuenta al administrador o a tu médico.");
  },
});

const vMe = v.union(
  v.null(),
  v.object({
    id: v.id("users"),
    name: v.string(),
    dni: v.string(),
    role: v.union(v.literal("admin"), v.literal("medico"), v.literal("paciente")),
    mustChangePassword: v.boolean(),
    hasFinger: v.boolean(),
    doctorName: v.union(v.string(), v.null()),
  }),
);

export const me = query({
  args: {},
  returns: vMe,
  handler: async (ctx) => {
    const u = await currentUser(ctx);
    if (!u) return null;
    const doctor = u.doctorId ? await ctx.db.get("users", u.doctorId) : null;
    return {
      id: u._id,
      name: u.name,
      dni: u.dni,
      role: u.role,
      mustChangePassword: u.mustChangePassword,
      hasFinger: u.fingerId !== undefined,
      doctorName: doctor?.name ?? null,
    };
  },
});

/** Primer ingreso: cambia la contraseña temporal sin pedirla otra vez. */
export const setInitialPassword = mutation({
  args: { newPassword: v.string() },
  returns: v.null(),
  handler: async (ctx, { newPassword }) => {
    const u = await currentUser(ctx);
    if (!u) fail("NO_SESSION", "Tu sesión terminó. Ingresa de nuevo.");
    if (!u.mustChangePassword) fail("NOT_NEEDED", "Tu contraseña ya fue cambiada.");
    const err = passwordError(newPassword);
    if (err) fail("WEAK_PASSWORD", err);
    if (/^Temp-\d{5}$/.test(newPassword)) fail("WEAK_PASSWORD", "Elige una contraseña distinta a la temporal.");
    await setPassword(ctx, u._id, newPassword);
    await ctx.db.patch("users", u._id, { mustChangePassword: false });
    return null;
  },
});

/** Tras cambiar la contraseña con `auth.changePassword` (ya no es temporal). */
export const markPasswordChanged = mutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const u = await currentUser(ctx);
    if (u && u.mustChangePassword) await ctx.db.patch("users", u._id, { mustChangePassword: false });
    return null;
  },
});

// ---------------------------------------------------------------------------
// Administración
// ---------------------------------------------------------------------------
const vUserRow = v.object({
  id: v.id("users"),
  dni: v.string(),
  name: v.string(),
  role: v.union(v.literal("admin"), v.literal("medico"), v.literal("paciente")),
  active: v.boolean(),
  mustChangePassword: v.boolean(),
  hasFinger: v.boolean(),
  fingerId: v.union(v.number(), v.null()),
  doctorId: v.union(v.id("users"), v.null()),
  doctorName: v.union(v.string(), v.null()),
});

function row(u: Doc<"users">, doctors: Map<string, string>) {
  return {
    id: u._id,
    dni: u.dni,
    name: u.name,
    role: u.role,
    active: u.active,
    mustChangePassword: u.mustChangePassword,
    hasFinger: u.fingerId !== undefined,
    fingerId: u.fingerId ?? null,
    doctorId: u.doctorId ?? null,
    doctorName: u.doctorId ? (doctors.get(u.doctorId) ?? null) : null,
  };
}

export const list = query({
  args: {},
  returns: v.array(vUserRow),
  handler: async (ctx) => {
    await requireRole(ctx, "admin");
    const all = [
      ...(await ctx.db.query("users").withIndex("by_role", (q) => q.eq("role", "admin")).take(50)),
      ...(await ctx.db.query("users").withIndex("by_role", (q) => q.eq("role", "medico")).take(200)),
      ...(await ctx.db.query("users").withIndex("by_role", (q) => q.eq("role", "paciente")).take(1000)),
    ];
    const doctors = new Map(all.filter((u) => u.role === "medico").map((u) => [u._id as string, u.name]));
    return all.map((u) => row(u, doctors));
  },
});

export const doctors = query({
  args: {},
  returns: v.array(v.object({ id: v.id("users"), name: v.string(), active: v.boolean() })),
  handler: async (ctx) => {
    await requireRole(ctx, "admin");
    const ds = await ctx.db.query("users").withIndex("by_role", (q) => q.eq("role", "medico")).take(200);
    return ds.map((d) => ({ id: d._id, name: d.name, active: d.active }));
  },
});

/** Admin: crea médicos o pacientes. Devuelve la contraseña temporal (se muestra una vez). */
export const create = mutation({
  args: {
    role: v.union(v.literal("medico"), v.literal("paciente")),
    dni: v.string(),
    name: v.string(),
    doctorId: v.optional(v.id("users")),
  },
  returns: v.object({ userId: v.id("users"), tempPassword: v.string() }),
  handler: async (ctx, args) => {
    await requireRole(ctx, "admin");
    let doctorId = undefined;
    if (args.role === "paciente") {
      if (!args.doctorId) fail("NO_DOCTOR", "Elige el médico del paciente.");
      const d = await ctx.db.get("users", args.doctorId);
      if (!d || d.role !== "medico" || !d.active) fail("NO_DOCTOR", "Ese médico no existe o está inactivo.");
      doctorId = d._id;
    }
    const password = tempPassword();
    const userId = await createAccount(ctx, {
      dni: args.dni,
      name: args.name,
      role: args.role,
      doctorId,
      password,
      mustChangePassword: true,
    });
    return { userId, tempPassword: password };
  },
});

/** Médico: crea un paciente que queda asignado a él mismo. */
export const createPatient = mutation({
  args: { dni: v.string(), name: v.string() },
  returns: v.object({ userId: v.id("users"), tempPassword: v.string() }),
  handler: async (ctx, args) => {
    const me = await requireRole(ctx, "medico");
    const password = tempPassword();
    const userId = await createAccount(ctx, {
      dni: args.dni,
      name: args.name,
      role: "paciente",
      doctorId: me._id,
      password,
      mustChangePassword: true,
    });
    return { userId, tempPassword: password };
  },
});

export const resetPassword = mutation({
  args: { userId: v.id("users") },
  returns: v.object({ tempPassword: v.string() }),
  handler: async (ctx, { userId }) => {
    const me = await requireRole(ctx, "admin");
    const u = await ctx.db.get("users", userId);
    if (!u) fail("NOT_FOUND", "Usuario no encontrado.");
    if (u._id === me._id) fail("SELF", "Cambia tu propia contraseña desde Mi cuenta.");
    const password = tempPassword();
    await setPassword(ctx, u._id, password);
    await ctx.db.patch("users", u._id, { mustChangePassword: true });
    return { tempPassword: password };
  },
});

export const assignDoctor = mutation({
  args: { patientId: v.id("users"), doctorId: v.id("users") },
  returns: v.null(),
  handler: async (ctx, { patientId, doctorId }) => {
    await requireRole(ctx, "admin");
    const p = await ctx.db.get("users", patientId);
    const d = await ctx.db.get("users", doctorId);
    if (!p || p.role !== "paciente") fail("NOT_FOUND", "Paciente no encontrado.");
    if (!d || d.role !== "medico" || !d.active) fail("NO_DOCTOR", "Ese médico no existe o está inactivo.");
    // El historial y la programación se conservan: solo cambia quién lo sigue.
    await ctx.db.patch("users", patientId, { doctorId });
    return null;
  },
});

export const setActive = mutation({
  args: { userId: v.id("users"), active: v.boolean() },
  returns: v.null(),
  handler: async (ctx, { userId, active }) => {
    const me = await requireRole(ctx, "admin");
    if (userId === me._id) fail("SELF", "No puedes desactivar tu propia cuenta.");
    const u = await ctx.db.get("users", userId);
    if (!u) fail("NOT_FOUND", "Usuario no encontrado.");
    await ctx.db.patch("users", userId, { active });
    return null;
  },
});

/** Borra la huella del paciente (en la base y en el sensor). Al ingresar tendrá que registrarla otra vez. */
export const deleteFinger = mutation({
  args: { patientId: v.id("users") },
  returns: v.null(),
  handler: async (ctx, { patientId }) => {
    await requireRole(ctx, "admin");
    const p = await ctx.db.get("users", patientId);
    if (!p || p.role !== "paciente") fail("NOT_FOUND", "Paciente no encontrado.");
    if (p.fingerId === undefined) return null;
    await ctx.db.insert("deviceCommands", {
      deviceCode: DEVICE_CODE,
      kind: "delete_finger",
      fingerId: p.fingerId,
      status: "pending",
    });
    await ctx.db.patch("users", patientId, { fingerId: undefined });
    return null;
  },
});
