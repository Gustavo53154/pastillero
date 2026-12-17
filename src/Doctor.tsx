import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { Bar, Card, FlashBox, Loading, Tabs, TempPassword, WeekGrid } from "./ui";
import { fmtDate, fmtTime, limaToday, useAction } from "./hooks";

export function DoctorHome() {
  const [tab, setTab] = useState<"seg" | "prog" | "nuevo">("seg");
  return (
    <>
      <Tabs
        tabs={[
          ["seg", "Seguimiento"],
          ["prog", "Programar"],
          ["nuevo", "Nuevo paciente"],
        ]}
        value={tab}
        onChange={setTab}
      />
      {tab === "seg" && <Tracking />}
      {tab === "prog" && <Schedules />}
      {tab === "nuevo" && <NewPatient />}
    </>
  );
}

export function Tracking() {
  const data = useQuery(api.tracking.doctorOverview);
  const [open, setOpen] = useState<string | null>(null);
  if (!data) return <Loading />;
  return (
    <>
      {data.lowStock.length > 0 && (
        <div className="fl err">
          Stock bajo:{" "}
          {data.lowStock.map((m) => `M${m.module} ${m.name} (quedan ${m.pills})`).join(", ")}. Avisa al administrador para recargar.
        </div>
      )}
      {data.patients.length === 0 && (
        <Card>
          <p className="mut" style={{ margin: 0 }}>
            Aún no tienes pacientes asignados.
          </p>
        </Card>
      )}
      {data.patients.map((p) => {
        const pct = p.week.pct;
        const bad = pct !== null && pct < 70;
        return (
          <Card key={p.id}>
            <div className="row sp">
              <div>
                <b>{p.name}</b>
                <div className="mut">
                  DNI {p.dni} · {p.hasFinger ? "huella registrada" : "sin huella"}
                  {p.mustChangePassword ? " · aún no ingresa" : ""}
                </div>
              </div>
              {bad ? <span className="chip ba">Atención</span> : pct === null ? <span className="chip">Nuevo</span> : <span className="chip ok">Al día</span>}
            </div>
            <div className="row sp" style={{ marginTop: 10 }}>
              <span className="mut">Cumplimiento 7 días</span>
              <b>{pct === null ? "--" : `${pct}%`}</b>
            </div>
            <div style={{ margin: "4px 0 8px" }}>
              <Bar pct={pct ?? 0} low={bad} />
            </div>
            <div className="row sp">
              <span className="mut">Hoy</span>
              <span>
                {p.today.taken} de {p.today.total} tomadas
                {p.today.due > p.today.dueTaken ? ` · ${p.today.due - p.today.dueTaken} atrasada(s)` : ""}
              </span>
            </div>
            {p.lastIntakeAt && <div className="mut">Última entrega: {fmtTime(p.lastIntakeAt)}</div>}
            <button className="btn s" style={{ marginTop: 10 }} onClick={() => setOpen(open === p.id ? null : p.id)}>
              {open === p.id ? "Ocultar detalle" : "Ver detalle"}
            </button>
            {open === p.id && <WeekGrid days={p.week.days} />}
          </Card>
        );
      })}
    </>
  );
}

export function Schedules() {
  const overview = useQuery(api.tracking.doctorOverview);
  const catalog = useQuery(api.meds.catalog);
  const [pid, setPid] = useState<string>("");
  const patients = overview?.patients ?? [];
  const patientId = (patients.some((p) => p.id === pid) ? pid : patients[0]?.id) as Id<"users"> | undefined;
  const rows = useQuery(api.schedules.forPatient, patientId ? { patientId } : "skip");
  const add = useMutation(api.schedules.add);
  const remove = useMutation(api.schedules.remove);
  const { flash, pending, run } = useAction();
  const [form, setForm] = useState({ med: "", times: "2", qty: "1", from: limaToday(), until: "" });

  if (!overview || !catalog) return <Loading />;
  if (patients.length === 0) return <Card><p className="mut" style={{ margin: 0 }}>Crea o recibe un paciente para programar dosis.</p></Card>;

  const loaded = catalog.filter((m) => m.loaded);
  const others = catalog.filter((m) => !m.loaded);
  const medId = form.med || loaded[0]?.id || "";
  const name = patients.find((p) => p.id === patientId)?.name ?? "";

  return (
    <>
      <FlashBox flash={flash} />
      <Card title="Programar dosis">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!patientId || !medId) return;
            await run(
              () =>
                add({
                  patientId,
                  medicationId: medId as Id<"medications">,
                  timesPerDay: Number(form.times),
                  qty: Number(form.qty),
                  fromDate: form.from,
                  untilDate: form.until || undefined,
                }),
              "Programación guardada.",
            );
          }}
        >
          <label htmlFor="pid">Paciente</label>
          <select id="pid" value={patientId} onChange={(e) => setPid(e.target.value)}>
            {patients.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <label htmlFor="med">Medicamento</label>
          <select id="med" value={medId} onChange={(e) => setForm({ ...form, med: e.target.value })}>
            <optgroup label="Disponibles">
              {loaded.map((m) => (
                <option key={m.id} value={m.id}>
                  M{m.module} · {m.name}
                  {m.available ? "" : " (módulo vacío)"}
                </option>
              ))}
            </optgroup>
            <optgroup label="No hay en el dispensador">
              {others.map((m) => (
                <option key={m.id} value={m.id} disabled>
                  M{m.module} · {m.name} (no hay)
                </option>
              ))}
            </optgroup>
          </select>
          <div className="row">
            <div className="grow">
              <label htmlFor="times">Tomas al día</label>
              <select id="times" value={form.times} onChange={(e) => setForm({ ...form, times: e.target.value })}>
                <option value="1">1 (06:00)</option>
                <option value="2">2 (06:00 y 18:00)</option>
                <option value="3">3 (06:00, 14:00 y 22:00)</option>
              </select>
            </div>
            <div style={{ width: 110 }}>
              <label htmlFor="qty">Pastillas</label>
              <input id="qty" type="number" min={1} max={4} value={form.qty} onChange={(e) => setForm({ ...form, qty: e.target.value })} />
            </div>
          </div>
          <div className="row">
            <div className="grow">
              <label htmlFor="from">Desde</label>
              <input id="from" type="date" value={form.from} min={limaToday()} onChange={(e) => setForm({ ...form, from: e.target.value })} required />
            </div>
            <div className="grow">
              <label htmlFor="until">Hasta (opcional)</label>
              <input id="until" type="date" value={form.until} min={form.from} onChange={(e) => setForm({ ...form, until: e.target.value })} />
            </div>
          </div>
          <p className="hint">Para aumentar o bajar la dosis, agrega el mismo medicamento con una fecha de inicio futura.</p>
          <button className="btn p w" disabled={pending || !medId}>
            Guardar programación
          </button>
        </form>
      </Card>
      <Card title={`Programación de ${name}`}>
        {!rows ? (
          <Loading />
        ) : rows.length === 0 ? (
          <p className="mut" style={{ margin: 0 }}>
            Sin programación.
          </p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Medicamento</th>
                <th>Dosis</th>
                <th>Desde</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className={r.state === "reemplazada" || r.state === "terminada" ? "dim" : ""}>
                  <td>
                    M{r.module} · {r.medicationName}
                  </td>
                  <td>
                    {r.qty} × {r.timesPerDay}
                    <div className="mut">{r.hours.map((h) => `${String(h).padStart(2, "0")}h`).join(" ")}</div>
                  </td>
                  <td>
                    {fmtDate(r.fromDate)}
                    {r.untilDate && <div className="mut">hasta {fmtDate(r.untilDate)}</div>}
                    <div>
                      <span className={`chip ${r.state === "vigente" ? "ok" : r.state === "futura" ? "ac" : ""}`}>{r.state}</span>
                    </div>
                  </td>
                  <td>
                    <button className="btn s danger" onClick={() => void run(() => remove({ scheduleId: r.id }), "Programación eliminada.")} aria-label="Eliminar">
                      Quitar
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}

function NewPatient() {
  const create = useMutation(api.users.createPatient);
  const { flash, pending, run } = useAction();
  const [dni, setDni] = useState("");
  const [name, setName] = useState("");
  const [temp, setTemp] = useState<{ name: string; password: string } | null>(null);
  return (
    <>
      <FlashBox flash={flash} />
      {temp && <TempPassword name={temp.name} password={temp.password} onClose={() => setTemp(null)} />}
      <Card title="Nuevo paciente">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            const r = await run(() => create({ dni, name }));
            if (r) {
              setTemp({ name, password: r.tempPassword });
              setDni("");
              setName("");
            }
          }}
        >
          <label htmlFor="ndni">DNI</label>
          <input id="ndni" inputMode="numeric" maxLength={8} value={dni} onChange={(e) => setDni(e.target.value.replace(/\D/g, ""))} required />
          <label htmlFor="nname">Nombre completo</label>
          <input id="nname" value={name} onChange={(e) => setName(e.target.value)} required />
          <button className="btn p w" disabled={pending}>
            Crear paciente
          </button>
        </form>
        <p className="hint">Quedará asignado a ti automáticamente. Recibirá una contraseña temporal que debe cambiar al ingresar.</p>
      </Card>
    </>
  );
}
