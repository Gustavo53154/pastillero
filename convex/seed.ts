/**
 * Datos iniciales. Ejecutar una vez:  npx convex run seed:init
 * Con demo (médicos, pacientes y recetas de prueba):  npx convex run seed:init '{"demo": true}'
 */
import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { MODULE_CAPACITY, addDays, createAccount, lima } from "./lib";

const CATALOG: string[][] = [
  ["Paracetamol 500 mg", "Ibuprofeno 400 mg", "Amoxicilina 500 mg", "Omeprazol 20 mg", "Loratadina 10 mg", "Aspirina 100 mg", "Vitamina D 1000 UI"],
  ["Losartán 50 mg", "Atorvastatina 20 mg", "Enalapril 10 mg", "Amlodipino 5 mg", "Hidroclorotiazida 25 mg", "Levotiroxina 50 mcg", "Carvedilol 6.25 mg"],
  ["Metformina 850 mg", "Furosemida 40 mg", "Glibenclamida 5 mg", "Captopril 25 mg", "Simvastatina 20 mg", "Ácido fólico 5 mg", "Calcio 600 mg"],
];

export const init = internalMutation({
  args: { demo: v.optional(v.boolean()) },
  returns: v.string(),
  handler: async (ctx, { demo }) => {
    const already = await ctx.db.query("medications").first();
    if (already) return "Ya hay datos: no se hizo nada.";

    // Catálogo (7 por módulo) y módulos con el primer medicamento cargado
    const firstMeds = [];
    for (let i = 0; i < CATALOG.length; i++) {
      const ids = [];
      for (let j = 0; j < CATALOG[i].length; j++) {
        ids.push(await ctx.db.insert("medications", { module: i + 1, slot: j + 1, name: CATALOG[i][j] }));
      }
      await ctx.db.insert("modules", { number: i + 1, medicationId: ids[0], pills: MODULE_CAPACITY });
      firstMeds.push(ids[0]);
    }

    await createAccount(ctx, {
      dni: "10000001",
      name: "Admin general",
      role: "admin",
      password: "Admin12345",
      mustChangePassword: false,
    });
    if (!demo) return "Listo: catálogo y admin (DNI 10000001 / Admin12345).";

    const lopez = await createAccount(ctx, { dni: "20000001", name: "Dra. Carmen López", role: "medico", password: "Medico12345", mustChangePassword: false });
    const ramos = await createAccount(ctx, { dni: "20000002", name: "Dr. Julio Ramos", role: "medico", password: "Medico12345", mustChangePassword: false });
    const ana = await createAccount(ctx, { dni: "30000001", name: "Ana Torres", role: "paciente", doctorId: lopez, password: "Temporal123", mustChangePassword: true });
    const luis = await createAccount(ctx, { dni: "30000002", name: "Luis Paredes", role: "paciente", doctorId: lopez, password: "Paciente12345", mustChangePassword: false });
    const rosa = await createAccount(ctx, { dni: "30000003", name: "Rosa Quispe", role: "paciente", doctorId: ramos, password: "Paciente12345", mustChangePassword: false });

    const today = lima().date;
    const [m1, m2, m3] = firstMeds;
    const add = (patientId: typeof ana, medicationId: typeof m1, timesPerDay: number, qty: number, fromDate: string, createdBy = lopez) =>
      ctx.db.insert("schedules", { patientId, medicationId, timesPerDay, qty, fromDate, createdBy });
    await add(luis, m2, 2, 1, today); // Losartán 2 veces al día
    await add(luis, m3, 3, 1, today); // Metformina 3 veces al día
    await add(luis, m3, 3, 2, addDays(today, 4)); // aumenta a 2 pastillas en 4 días
    await add(ana, m1, 3, 1, today); // Paracetamol 3 veces al día
    await add(rosa, m2, 2, 1, today, ramos); // Losartán 2 veces al día
    await add(rosa, m1, 2, 1, today, ramos); // Paracetamol 2 veces al día
    return "Listo con demo. Revisa CLAUDE.md para los usuarios de prueba.";
  },
});
