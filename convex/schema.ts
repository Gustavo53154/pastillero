import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export const vRole = v.union(
  v.literal("admin"),
  v.literal("medico"),
  v.literal("paciente"),
);

export const vPurpose = v.union(
  v.literal("dia"), // retirar todas las dosis del día (token + huella)
  v.literal("registro"), // registrar la huella por primera vez (token + enrolamiento)
  v.literal("recuperar"), // recuperar contraseña con la huella
);

export const vSessionStatus = v.union(
  v.literal("token"), // el token se muestra en la OLED, falta escribirlo en el celular
  v.literal("esperando_huella"),
  v.literal("sin_huella"), // huellero deshabilitado: tras el token se entrega sin huella
  v.literal("enrolando"),
  v.literal("verificado"), // recuperar: huella correcta, falta crear la clave nueva
  v.literal("listo"),
  v.literal("cancelado"),
  v.literal("expirado"),
);

export const vMode = v.union(
  v.literal("rapido"),
  v.literal("dia"),
  v.literal("offline"),
  v.literal("sin_huella"), // entrega excepcional con el huellero deshabilitado
);

export default defineSchema({
  // Una fila por cuenta. El DNI también vive en el componente de usuario de
  // Convex Auth (es el "username" del inicio de sesión); aquí se copia para
  // listar y buscar sin llamar al componente por cada fila.
  users: defineTable({
    dni: v.string(),
    name: v.string(),
    role: vRole,
    doctorId: v.optional(v.id("users")),
    mustChangePassword: v.boolean(),
    fingerId: v.optional(v.number()), // posición de la huella en el ZA620_M5
    active: v.boolean(),
  })
    .index("by_dni", ["dni"])
    .index("by_role", ["role"])
    .index("by_doctor", ["doctorId"])
    .index("by_fingerId", ["fingerId"]),

  // Catálogo: 7 medicamentos posibles por módulo (21 en total).
  medications: defineTable({
    module: v.number(), // 1..3
    slot: v.number(), // 1..7 (orden dentro del módulo)
    name: v.string(),
  }).index("by_module_slot", ["module", "slot"]),

  // Estado físico de cada módulo: qué medicamento tiene cargado y cuántas
  // pastillas quedan (estimado, máximo 7).
  modules: defineTable({
    number: v.number(), // 1..3
    medicationId: v.union(v.id("medications"), v.null()),
    pills: v.number(),
    // El servo ya volvió a 0° y se puede cargar a mano ("Preparar recarga").
    prepared: v.optional(v.boolean()),
  }).index("by_number", ["number"]),

  refills: defineTable({
    at: v.number(),
    byUserId: v.id("users"),
    byName: v.string(),
    modules: v.array(v.number()),
  }),

  // Programación del médico. Para cambiar la dosis desde cierta fecha se
  // agrega otra fila del mismo medicamento con un `fromDate` posterior: para
  // cada día manda la fila con el `fromDate` más reciente que ya empezó.
  schedules: defineTable({
    patientId: v.id("users"),
    medicationId: v.id("medications"),
    timesPerDay: v.number(), // 1 (06), 2 (06, 18) o 3 (06, 14, 22)
    qty: v.number(), // pastillas por toma
    fromDate: v.string(), // YYYY-MM-DD (hora de Lima)
    untilDate: v.optional(v.string()),
    createdBy: v.id("users"),
  }).index("by_patient", ["patientId"]),

  // Una fila por dosis entregada. `key` = fecha|hora|medicamento.
  intakes: defineTable({
    patientId: v.id("users"),
    date: v.string(),
    hour: v.number(),
    medicationId: v.id("medications"),
    qty: v.number(),
    key: v.string(),
    takenAt: v.number(),
    mode: vMode,
    dispenseId: v.optional(v.id("dispenses")),
  })
    .index("by_patient_date", ["patientId", "date"])
    .index("by_patient_key", ["patientId", "key"]),

  devices: defineTable({
    code: v.string(),
    lastSeenAt: v.number(),
    temp: v.optional(v.number()),
    hum: v.optional(v.number()),
    rssi: v.optional(v.number()),
    fw: v.optional(v.string()),
    fpCount: v.optional(v.number()),
    offline: v.optional(v.boolean()),
    // El admin lo activa si el sensor de huellas falla: "Tomar dosis del día" entrega solo con el token.
    fingerDisabled: v.optional(v.boolean()),
  }).index("by_code", ["code"]),

  // Sesión en el dispensador (token de 3 dígitos, registro de huella o
  // recuperación de contraseña). Solo una activa por dispositivo.
  deviceSessions: defineTable({
    deviceCode: v.string(),
    patientId: v.id("users"),
    purpose: vPurpose,
    status: vSessionStatus,
    active: v.boolean(),
    token: v.string(),
    tries: v.number(),
    expiresAt: v.number(),
    secret: v.optional(v.string()), // solo "recuperar": lo guarda el navegador
    fingerId: v.optional(v.number()), // solo "registro"
    message: v.optional(v.string()),
  })
    .index("by_device_active", ["deviceCode", "active"])
    .index("by_patient", ["patientId"]),

  deviceCommands: defineTable({
    deviceCode: v.string(),
    kind: v.union(
      v.literal("home"),
      v.literal("enroll"),
      v.literal("delete_finger"),
    ),
    module: v.optional(v.number()), // home: 0 = todos
    fingerId: v.optional(v.number()),
    sessionId: v.optional(v.id("deviceSessions")),
    status: v.union(
      v.literal("pending"),
      v.literal("sent"),
      v.literal("done"),
      v.literal("failed"),
    ),
    sentAt: v.optional(v.number()),
    result: v.optional(v.string()),
  }).index("by_device_status", ["deviceCode", "status"]),

  dispenses: defineTable({
    deviceCode: v.string(),
    patientId: v.id("users"),
    mode: vMode,
    items: v.array(
      v.object({
        medicationId: v.id("medications"),
        module: v.number(),
        count: v.number(),
        doses: v.array(v.object({ key: v.string(), hour: v.number(), qty: v.number() })),
      }),
    ),
    date: v.string(),
    status: v.union(v.literal("pending"), v.literal("done"), v.literal("failed")),
    finishedAt: v.optional(v.number()),
  })
    .index("by_device_status", ["deviceCode", "status"])
    .index("by_patient", ["patientId"]),
});
