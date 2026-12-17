import { ConvexError } from "convex/values";
import { getAuthUserId } from "@convex-dev/auth/server";
import { DEFAULT_MIN_PASSWORD_LENGTH } from "@convex-dev/auth/methods/username-password";
import { components } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";

export const DEVICE_CODE = "principal";
export const MODULES = [1, 2, 3] as const;
export const MODULE_CAPACITY = 7; // pastillas por módulo
export const FINGER_MAX_ID = 200; // posiciones de huella que se usan en el sensor
export const TOKEN_TTL_MS = 120_000;
export const DEVICE_ONLINE_MS = 60_000;
export const MIN_PASSWORD = DEFAULT_MIN_PASSWORD_LENGTH;

// ---------------------------------------------------------------------------
// Errores con código para que la web pueda mostrar el mensaje
// ---------------------------------------------------------------------------
export function fail(code: string, message: string): never {
  throw new ConvexError({ code, message });
}

// ---------------------------------------------------------------------------
// Hora de Lima (UTC-5 todo el año, Perú no usa horario de verano)
// ---------------------------------------------------------------------------
const LIMA_OFFSET_MS = -5 * 3600_000;

export function lima(ms: number = Date.now()) {
  const d = new Date(ms + LIMA_OFFSET_MS);
  return {
    date: d.toISOString().slice(0, 10),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
  };
}

export function addDays(date: string, n: number): string {
  const d = new Date(date + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function isDate(s: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s + "T12:00:00Z"));
}

/** Horas de toma según cuántas veces al día. */
export function doseHours(timesPerDay: number): number[] {
  if (timesPerDay === 1) return [6];
  if (timesPerDay === 2) return [6, 18];
  return [6, 14, 22];
}

export function slotName(hour: number) {
  return hour < 12 ? "Mañana" : hour < 18 ? "Tarde" : "Noche";
}

// ---------------------------------------------------------------------------
// Usuarios y permisos
// ---------------------------------------------------------------------------
export async function currentUser(ctx: QueryCtx): Promise<Doc<"users"> | null> {
  const userId = await getAuthUserId(ctx);
  if (userId === null) return null;
  const user = await ctx.db.get("users", userId);
  return user && user.active ? user : null;
}

export async function requireRole(
  ctx: QueryCtx,
  ...roles: Array<Doc<"users">["role"]>
): Promise<Doc<"users">> {
  const user = await currentUser(ctx);
  if (!user) fail("NO_SESSION", "Tu sesión terminó. Ingresa de nuevo.");
  if (!roles.includes(user.role)) fail("FORBIDDEN", "No tienes permiso para esto.");
  return user;
}

/** El médico solo puede ver o tocar a sus propios pacientes; el admin a todos. */
export async function requirePatientAccess(
  ctx: QueryCtx,
  patientId: Id<"users">,
): Promise<{ me: Doc<"users">; patient: Doc<"users"> }> {
  const me = await requireRole(ctx, "admin", "medico");
  const patient = await ctx.db.get("users", patientId);
  if (!patient || patient.role !== "paciente") fail("NOT_FOUND", "Paciente no encontrado.");
  if (me.role === "medico" && patient.doctorId !== me._id) {
    fail("FORBIDDEN", "Este paciente no está asignado a ti.");
  }
  return { me, patient };
}

export function firstName(name: string) {
  return name.trim().split(/\s+/)[0] ?? name;
}

// ---------------------------------------------------------------------------
// Cuentas (DNI + contraseña con Convex Auth)
// ---------------------------------------------------------------------------
function randomInt(max: number) {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return buf[0] % max;
}

/** Contraseña temporal de 10 caracteres, p. ej. "Temp-48213". */
export function tempPassword() {
  let digits = "";
  for (let i = 0; i < 5; i++) digits += String(randomInt(10));
  return `Temp-${digits}`;
}

export function randomToken() {
  return String(100 + randomInt(900)); // 100..999
}

export function passwordError(p: string): string | null {
  if (p.length < MIN_PASSWORD) return `Usa al menos ${MIN_PASSWORD} caracteres.`;
  if (p.length > 100) return "La contraseña es demasiado larga.";
  if (p.trim() !== p) return "La contraseña no puede empezar ni terminar con espacios.";
  return null;
}

/**
 * Crea una cuenta sin sesión: la fila de `users`, el DNI como nombre de usuario
 * y la contraseña. Solo la llaman mutaciones que ya comprobaron permisos
 * (admin o médico) o el seed.
 */
export async function createAccount(
  ctx: MutationCtx,
  args: {
    dni: string;
    name: string;
    role: Doc<"users">["role"];
    doctorId?: Id<"users">;
    password: string;
    mustChangePassword: boolean;
  },
): Promise<Id<"users">> {
  const dni = args.dni.trim();
  if (!/^\d{8}$/.test(dni)) fail("BAD_DNI", "El DNI debe tener 8 dígitos.");
  const name = args.name.trim();
  if (name.length < 3) fail("BAD_NAME", "Escribe el nombre completo.");
  const existing = await ctx.db
    .query("users")
    .withIndex("by_dni", (q) => q.eq("dni", dni))
    .first();
  if (existing) fail("DNI_TAKEN", "Ya existe un usuario con ese DNI.");
  const taken = await ctx.runQuery(components.authUsername.public.getUserIdByUsername, {
    username: dni,
  });
  if (taken !== null) fail("DNI_TAKEN", "Ya existe un usuario con ese DNI.");

  const userId = await ctx.db.insert("users", {
    dni,
    name,
    role: args.role,
    doctorId: args.doctorId,
    mustChangePassword: args.mustChangePassword,
    active: true,
  });
  await ctx.runMutation(components.auth.public.markUserIdCreated, { userId });
  const u = await ctx.runMutation(components.authUsername.public.setUsername, {
    userId,
    username: dni,
  });
  if (!u.success) throw new Error("No se pudo guardar el DNI: " + JSON.stringify(u.userError));
  await setPassword(ctx, userId, args.password);
  return userId;
}

/**
 * Cambia la contraseña de un usuario sin pedir la anterior. Solo para casos ya
 * verificados: contraseña temporal del admin, primer ingreso, o recuperación
 * con la huella en el dispensador.
 */
export async function setPassword(ctx: MutationCtx, userId: Id<"users">, password: string) {
  const r = await ctx.runMutation(
    components.authPassword.public._internal_dangerous_setPassword,
    { userId, password, minimumLength: MIN_PASSWORD },
  );
  if (!r.success) {
    const e = r.userError;
    if (e.error === "PASSWORD_TOO_COMMON") fail("WEAK_PASSWORD", "Esa contraseña es muy común. Elige otra.");
    if (e.error === "PASSWORD_TOO_SHORT") fail("WEAK_PASSWORD", `Usa al menos ${MIN_PASSWORD} caracteres.`);
    fail("WEAK_PASSWORD", "La contraseña no es válida.");
  }
}

// ---------------------------------------------------------------------------
// Dosis del día (se calculan a partir de la programación)
// ---------------------------------------------------------------------------
export type Dose = {
  key: string;
  hour: number;
  medicationId: Id<"medications">;
  qty: number;
};

export async function dosesFor(
  ctx: QueryCtx,
  patientId: Id<"users">,
  date: string,
): Promise<Dose[]> {
  const rows = await ctx.db
    .query("schedules")
    .withIndex("by_patient", (q) => q.eq("patientId", patientId))
    .take(200);
  const byMed = new Map<string, Doc<"schedules">>();
  for (const s of rows) {
    if (s.fromDate > date) continue;
    const cur = byMed.get(s.medicationId);
    if (!cur || s.fromDate > cur.fromDate || (s.fromDate === cur.fromDate && s._creationTime > cur._creationTime)) {
      byMed.set(s.medicationId, s);
    }
  }
  const out: Dose[] = [];
  for (const s of byMed.values()) {
    if (s.untilDate && s.untilDate < date) continue;
    if (s.qty <= 0) continue;
    for (const hour of doseHours(s.timesPerDay)) {
      out.push({ key: `${date}|${hour}|${s.medicationId}`, hour, medicationId: s.medicationId, qty: s.qty });
    }
  }
  return out.sort((a, b) => a.hour - b.hour || a.medicationId.localeCompare(b.medicationId));
}

export async function takenKeys(ctx: QueryCtx, patientId: Id<"users">, date: string) {
  const rows = await ctx.db
    .query("intakes")
    .withIndex("by_patient_date", (q) => q.eq("patientId", patientId).eq("date", date))
    .take(200);
  return new Map(rows.map((r) => [r.key, r] as const));
}

/** Modo rápido: todas las dosis de hoy cuya hora ya llegó y no se tomaron (se acumulan). */
export type DoseResult = { ok: false; error: string } | { ok: true; date: string; doses: Dose[] };

export async function dueNow(ctx: QueryCtx, patientId: Id<"users">, now = Date.now()): Promise<DoseResult> {
  const { date, hour } = lima(now);
  const all = await dosesFor(ctx, patientId, date);
  const taken = await takenKeys(ctx, patientId, date);
  if (all.length === 0) return { ok: false, error: "No tienes dosis programadas hoy." };
  const due = all.filter((d) => d.hour <= hour && !taken.has(d.key));
  if (due.length > 0) return { ok: true, date, doses: due };
  if (all.every((d) => taken.has(d.key))) return { ok: false, error: "Ya tomaste todas tus dosis de hoy." };
  if (all.some((d) => d.hour <= hour)) return { ok: false, error: "Ya tomaste la dosis de este turno." };
  const next = all.find((d) => d.hour > hour)!;
  return { ok: false, error: `Aún no es hora. Tu próxima dosis es a las ${String(next.hour).padStart(2, "0")}:00.` };
}

/** Con token: todas las dosis de hoy que faltan, incluidas las de más tarde. */
export async function remainingToday(ctx: QueryCtx, patientId: Id<"users">, now = Date.now()): Promise<DoseResult> {
  const { date } = lima(now);
  const all = await dosesFor(ctx, patientId, date);
  const taken = await takenKeys(ctx, patientId, date);
  if (all.length === 0) return { ok: false, error: "No tienes dosis programadas hoy." };
  const left = all.filter((d) => !taken.has(d.key));
  if (left.length === 0) return { ok: false, error: "Ya tomaste todas tus dosis de hoy." };
  return { ok: true, date, doses: left };
}

// ---------------------------------------------------------------------------
// Dispositivo
// ---------------------------------------------------------------------------
export async function getDevice(ctx: QueryCtx, code = DEVICE_CODE) {
  return await ctx.db
    .query("devices")
    .withIndex("by_code", (q) => q.eq("code", code))
    .unique();
}

export async function activeSession(ctx: QueryCtx, code = DEVICE_CODE, now = Date.now()) {
  const s = await ctx.db
    .query("deviceSessions")
    .withIndex("by_device_active", (q) => q.eq("deviceCode", code).eq("active", true))
    .first();
  if (!s) return null;
  return s.expiresAt > now ? s : null;
}

export async function moduleRows(ctx: QueryCtx) {
  const rows = await ctx.db.query("modules").withIndex("by_number").take(10);
  return rows;
}

/** Quita tildes y recorta para la OLED (la fuente del SSD1306 no tiene tildes). */
export function oled(s: string, max = 21) {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/ñ/g, "n")
    .replace(/Ñ/g, "N")
    .replace(/[^\x20-\x7e]/g, "")
    .slice(0, max);
}
