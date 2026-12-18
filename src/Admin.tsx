import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { Tracking } from "./Doctor";
import { Bar, Card, FlashBox, Loading, Tabs, TempPassword } from "./ui";
import { fmtTime, useAction } from "./hooks";

type Tab = "usuarios" | "asignar" | "stock" | "disp" | "seg";

export function AdminHome() {
  const [tab, setTab] = useState<Tab>("usuarios");
  return (
    <>
      <Tabs
        tabs={[
          ["usuarios", "Usuarios"],
          ["asignar", "Asignaciones"],
          ["stock", "Inventario"],
          ["disp", "Dispensador"],
          ["seg", "Seguimiento"],
        ]}
        value={tab}
        onChange={setTab}
      />
      {tab === "usuarios" && <Users />}
      {tab === "asignar" && <Assign />}
      {tab === "stock" && <Inventory />}
      {tab === "disp" && <Device />}
      {tab === "seg" && <Tracking />}
    </>
  );
}

const ROLE = { admin: "Administrador", medico: "Médico", paciente: "Paciente" } as const;

function Users() {
  const users = useQuery(api.users.list);
  const doctors = useQuery(api.users.doctors);
  const create = useMutation(api.users.create);
  const reset = useMutation(api.users.resetPassword);
  const setActive = useMutation(api.users.setActive);
  const deleteFinger = useMutation(api.users.deleteFinger);
  const { flash, pending, run } = useAction();
  const [role, setRole] = useState<"medico" | "paciente">("medico");
  const [dni, setDni] = useState("");
  const [name, setName] = useState("");
  const [doc, setDoc] = useState("");
  const [temp, setTemp] = useState<{ name: string; password: string } | null>(null);

  if (!users || !doctors) return <Loading />;
  const activeDoctors = doctors.filter((d) => d.active);
  const doctorId = doc || activeDoctors[0]?.id;

  return (
    <>
      <FlashBox flash={flash} />
      {temp && <TempPassword name={temp.name} password={temp.password} onClose={() => setTemp(null)} />}
      <Card title="Crear usuario">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            const r = await run(() =>
              create({ role, dni, name, doctorId: role === "paciente" ? (doctorId as Id<"users">) : undefined }),
            );
            if (r) {
              setTemp({ name, password: r.tempPassword });
              setDni("");
              setName("");
            }
          }}
        >
          <label htmlFor="role">Rol</label>
          <select id="role" value={role} onChange={(e) => setRole(e.target.value as "medico" | "paciente")}>
            <option value="medico">Médico</option>
            <option value="paciente">Paciente</option>
          </select>
          <label htmlFor="udni">DNI</label>
          <input id="udni" inputMode="numeric" maxLength={8} value={dni} onChange={(e) => setDni(e.target.value.replace(/\D/g, ""))} required />
          <label htmlFor="uname">Nombre completo</label>
          <input id="uname" value={name} onChange={(e) => setName(e.target.value)} required />
          {role === "paciente" && (
            <>
              <label htmlFor="udoc">Médico asignado</label>
              <select id="udoc" value={doctorId ?? ""} onChange={(e) => setDoc(e.target.value)} required>
                {activeDoctors.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </>
          )}
          <button className="btn p w" disabled={pending || (role === "paciente" && !doctorId)}>
            Crear usuario
          </button>
        </form>
      </Card>
      <Card title="Usuarios">
        {users.map((u) => (
          <div key={u.id} className={`li wrap ${u.active ? "" : "dim"}`}>
            <div className="grow" style={{ minWidth: 180 }}>
              <div>
                {u.name} {!u.active && <span className="chip">Inactivo</span>}
              </div>
              <div className="mut">
                {ROLE[u.role]} · DNI {u.dni}
                {u.doctorName ? ` · ${u.doctorName}` : ""}
                {u.role === "paciente" ? (u.hasFinger ? ` · huella #${u.fingerId}` : " · sin huella") : ""}
                {u.mustChangePassword ? " · clave temporal" : ""}
              </div>
            </div>
            {u.role !== "admin" && (
              <div className="row wrap">
                <button
                  className="btn s"
                  onClick={async () => {
                    const r = await run(() => reset({ userId: u.id }));
                    if (r) setTemp({ name: u.name, password: r.tempPassword });
                  }}
                >
                  Restablecer clave
                </button>
                {u.role === "paciente" && u.hasFinger && (
                  <button className="btn s" onClick={() => void run(() => deleteFinger({ patientId: u.id }), `Huella de ${u.name} borrada. La registrará otra vez al ingresar.`)}>
                    Borrar huella
                  </button>
                )}
                <button className="btn s" onClick={() => void run(() => setActive({ userId: u.id, active: !u.active }))}>
                  {u.active ? "Desactivar" : "Activar"}
                </button>
              </div>
            )}
          </div>
        ))}
      </Card>
    </>
  );
}

function Assign() {
  const users = useQuery(api.users.list);
  const doctors = useQuery(api.users.doctors);
  const assign = useMutation(api.users.assignDoctor);
  const { flash, pending, run } = useAction();
  const [pid, setPid] = useState("");
  const [did, setDid] = useState("");
  if (!users || !doctors) return <Loading />;
  const patients = users.filter((u) => u.role === "paciente");
  const activeDoctors = doctors.filter((d) => d.active);
  const patientId = pid || patients[0]?.id;
  const doctorId = did || activeDoctors[0]?.id;
  return (
    <>
      <FlashBox flash={flash} />
      <Card title="Asignar médico a un paciente">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!patientId || !doctorId) return;
            const p = patients.find((x) => x.id === patientId)!;
            const d = activeDoctors.find((x) => x.id === doctorId)!;
            await run(() => assign({ patientId: patientId as Id<"users">, doctorId: doctorId as Id<"users"> }), `${p.name} ahora es paciente de ${d.name}.`);
          }}
        >
          <label htmlFor="apid">Paciente</label>
          <select id="apid" value={patientId ?? ""} onChange={(e) => setPid(e.target.value)}>
            {patients.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} {p.doctorName ? `(${p.doctorName})` : ""}
              </option>
            ))}
          </select>
          <label htmlFor="adid">Nuevo médico</label>
          <select id="adid" value={doctorId ?? ""} onChange={(e) => setDid(e.target.value)}>
            {activeDoctors.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
          <button className="btn p w" disabled={pending || !patientId || !doctorId}>
            Asignar
          </button>
          <p className="hint">El historial y la programación del paciente se conservan al reasignarlo.</p>
        </form>
      </Card>
      <Card title="Pacientes por médico">
        {doctors.map((d) => {
          const mine = patients.filter((p) => p.doctorId === d.id);
          return (
            <div key={d.id} style={{ marginBottom: 8 }}>
              <div className="li">
                <b>{d.name}</b>
                <span className="chip ac">{mine.length} pacientes</span>
              </div>
              {mine.map((p) => (
                <div key={p.id} className="mut" style={{ paddingLeft: 10 }}>
                  {p.name}
                </div>
              ))}
            </div>
          );
        })}
      </Card>
    </>
  );
}

function Inventory() {
  const inv = useQuery(api.meds.inventory);
  const refill = useMutation(api.meds.refill);
  const prepare = useMutation(api.meds.prepareRefill);
  const device = useQuery(api.tracking.deviceStatus);
  const setLoaded = useMutation(api.meds.setLoaded);
  const rename = useMutation(api.meds.rename);
  const { flash, pending, run } = useAction();
  const [editing, setEditing] = useState<{ id: Id<"medications">; name: string } | null>(null);
  if (!inv) return <Loading />;
  const cap = inv.capacity;
  const anyPrepared = inv.modules.some((m) => m.prepared && m.medicationId);
  const doRefill = (module?: number) =>
    run(
      () => refill({ module }),
      (mods) => `Recarga registrada: ${mods.map((n) => "M" + n).join(", ")} con ${cap} pastillas.`,
    );
  return (
    <>
      <FlashBox flash={flash} />
      <Card title="Recarga del dispensador">
        <p className="mut" style={{ margin: "0 0 8px" }}>
          {inv.lastRefill
            ? `Última recarga: ${fmtTime(inv.lastRefill.at)} · ${inv.lastRefill.byName} · ${inv.lastRefill.modules.map((m) => "M" + m).join(", ")}`
            : "Aún no se ha informado ninguna recarga."}
        </p>
        <ol className="mut" style={{ margin: "0 0 6px", paddingLeft: 18 }}>
          <li>Presiona Preparar recarga: los servos vuelven a 0°.</li>
          <li>Coloca a mano las {cap} pastillas en los espacios de cada módulo.</li>
          <li>Presiona Ya recargué.</li>
        </ol>
        {device && !device.online && <div className="fl err">El dispensador está desconectado: la preparación se hará cuando vuelva.</div>}
        {inv.homeFailed && <div className="fl err">No se pudo preparar: {inv.homeFailed}</div>}
        {inv.homing && <div className="fl inf">Esperando al dispensador… los servos están volviendo a 0°.</div>}
        {!inv.homing && anyPrepared && <div className="fl ok">Listo para cargar. Coloca las pastillas y confirma.</div>}
        <div className="row">
          <button className="btn grow" disabled={pending || inv.homing} onClick={() => void run(() => prepare({}))}>
            1. Preparar recarga
          </button>
          <button className="btn p grow" disabled={pending || inv.homing || !anyPrepared} onClick={() => void doRefill()}>
            2. Ya recargué
          </button>
        </div>
        <p className="hint">Mientras un módulo está en recarga no entrega pastillas.</p>
      </Card>
      <div className="fl inf">Stock estimado: se descuenta con cada entrega, sin sensores. Cada módulo tiene un solo medicamento cargado a la vez.</div>
      {inv.modules.map((m) => (
        <Card
          key={m.number}
          title={`Módulo ${m.number}`}
          right={
            m.prepared ? (
              <span className="row">
                <span className="chip wa">En recarga</span>
                <button className="btn s p" disabled={pending || !m.medicationId} onClick={() => void doRefill(m.number)}>
                  Ya recargué
                </button>
              </span>
            ) : (
              <button className="btn s" disabled={pending || inv.homing || !m.medicationId} onClick={() => void run(() => prepare({ module: m.number }))}>
                Preparar recarga
              </button>
            )
          }
        >
          <div className="row sp">
            <span>{m.medicationName ?? "Sin medicamento"}</span>
            <b>
              {m.pills} de {cap}
            </b>
          </div>
          <div style={{ margin: "6px 0 10px" }}>
            <Bar pct={(m.pills * 100) / cap} low={m.pills <= 2} />
          </div>
          <label htmlFor={`load${m.number}`}>Medicamento cargado</label>
          <select
            id={`load${m.number}`}
            value={m.medicationId ?? ""}
            onChange={(e) => {
              const v = e.target.value;
              void run(
                () => setLoaded({ module: m.number, medicationId: v ? (v as Id<"medications">) : null }),
                "Medicamento cambiado. Recarga el módulo y márcalo lleno.",
              );
            }}
          >
            <option value="">Ninguno</option>
            {m.options.map((o) => (
              <option key={o.id} value={o.id}>
                M{m.number} · {o.name}
              </option>
            ))}
          </select>
          <div style={{ marginTop: 10 }}>
            {m.options.map((o) => {
              const isLoaded = o.id === m.medicationId;
              return (
                <div key={o.id} className={`li ${isLoaded ? "" : "dim"}`}>
                  {editing?.id === o.id ? (
                    <form
                      className="row grow"
                      onSubmit={async (e) => {
                        e.preventDefault();
                        const r = await run(() => rename({ medicationId: o.id, name: editing.name }), "Nombre actualizado.");
                        if (r !== undefined) setEditing(null);
                      }}
                    >
                      <input value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} autoFocus aria-label="Nombre del medicamento" />
                      <button className="btn s p">Guardar</button>
                    </form>
                  ) : (
                    <>
                      <span>
                        M{m.number} · {o.name} {isLoaded ? <span className="chip ok">Cargado</span> : <span className="chip">No hay</span>}
                      </span>
                      <button className="btn s" onClick={() => setEditing({ id: o.id, name: o.name })}>
                        Editar
                      </button>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        </Card>
      ))}
    </>
  );
}

function Device() {
  const d = useQuery(api.tracking.deviceStatus);
  const setOff = useMutation(api.sessions.setFingerDisabled);
  const { flash, pending, run } = useAction();
  if (!d) return <Loading />;
  return (
    <Card title="Dispensador" right={<span className={`chip ${d.online ? "ok" : "ba"}`}>{d.online ? "Conectado" : "Desconectado"}</span>}>
      <div className="li">
        <span className="mut">Última señal</span>
        <span>{d.lastSeenAt ? fmtTime(d.lastSeenAt) : "Nunca"}</span>
      </div>
      <div className="li">
        <span className="mut">Temperatura / humedad</span>
        <span>
          {d.temp != null ? `${d.temp.toFixed(1)} °C` : "--"} / {d.hum != null ? `${Math.round(d.hum)} %` : "--"}
        </span>
      </div>
      <div className="li">
        <span className="mut">Señal WiFi</span>
        <span>{d.rssi != null ? `${d.rssi} dBm` : "--"}</span>
      </div>
      <div className="li">
        <span className="mut">Huellas en el sensor</span>
        <span>{d.fpCount ?? "--"}</span>
      </div>
      <div className="li">
        <span className="mut">Firmware</span>
        <span>{d.fw ?? "--"}</span>
      </div>
      <div className="li">
        <span className="mut">Huellero</span>
        <span className={`chip ${d.fingerDisabled ? "ba" : "ok"}`}>{d.fingerDisabled ? "Deshabilitado" : "Habilitado"}</span>
      </div>
      <FlashBox flash={flash} />
      <button className="btn w" disabled={pending} onClick={() => void run(() => setOff({ disabled: !d.fingerDisabled }))}>
        {d.fingerDisabled ? "Volver a habilitar el huellero" : "Deshabilitar el huellero (modo excepcional)"}
      </button>
      {d.fingerDisabled && (
        <p className="hint">Con el huellero deshabilitado, los pacientes reciben su dosis del día con solo el token de la OLED, sin huella.</p>
      )}
      <p className="hint">Se considera desconectado si no responde en 1 minuto. La temperatura se actualiza cada minuto aprox.</p>
    </Card>
  );
}
