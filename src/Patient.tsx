import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { api } from "../convex/_generated/api";
import { Bar, Card, FlashBox, Loading, Tabs } from "./ui";
import { fmtDate, pad, useAction, useSecondsLeft } from "./hooks";

export function PatientHome() {
  const [tab, setTab] = useState<"hoy" | "hist">("hoy");
  return (
    <>
      <Tabs
        tabs={[
          ["hoy", "Hoy"],
          ["hist", "Historial"],
        ]}
        value={tab}
        onChange={setTab}
      />
      {tab === "hoy" ? <Today /> : <History />}
    </>
  );
}

function Today() {
  const today = useQuery(api.tracking.myToday);
  if (!today) return <Loading />;
  return (
    <>
      <Card>
        <h2 style={{ textTransform: "capitalize" }}>{fmtDate(today.date, true)}</h2>
        <div className="mut">
          Hora en Lima: {pad(today.hour)}:{pad(today.minute)}
        </div>
        <div style={{ marginTop: 8 }}>
          {today.slots.length === 0 && <p className="mut">No tienes dosis programadas hoy.</p>}
          {today.slots.map((s) => (
            <div key={s.hour} className="li" style={{ alignItems: "flex-start" }}>
              <div>
                <div style={{ fontWeight: 600 }}>
                  {s.label} · {pad(s.hour)}:00
                </div>
                {s.items.map((i, n) => (
                  <div key={n} className="mut">
                    {i.name} · {i.qty} {i.qty > 1 ? "pastillas" : "pastilla"}
                  </div>
                ))}
              </div>
              {s.state === "tomada" ? (
                <span className="chip ok">Tomada</span>
              ) : s.state === "pendiente" ? (
                <span className="chip wa">Pendiente</span>
              ) : (
                <span className="chip">Próxima</span>
              )}
            </div>
          ))}
        </div>
      </Card>
      <Card title="Recoger pastillas">
        {today.remaining > 0 ? (
          <SessionFlow purpose="dia" />
        ) : (
          <p className="mut" style={{ margin: 0 }}>
            {today.slots.length ? "Ya recogiste todas tus dosis de hoy." : "Hoy no tienes nada que recoger."}
          </p>
        )}
        <p className="hint">
          Atajo: en el dispensador, coloca tu huella sin entrar a la web y recibes las dosis que ya te tocan según la hora.
        </p>
      </Card>
    </>
  );
}

function History() {
  const h = useQuery(api.tracking.myHistory);
  if (!h) return <Loading />;
  return (
    <Card title="Últimos 7 días">
      {h.pct === null ? (
        <p className="mut">Aún no hay historial.</p>
      ) : (
        <>
          <div className="row sp">
            <span>Cumplimiento</span>
            <b>{h.pct}%</b>
          </div>
          <div style={{ margin: "6px 0" }}>
            <Bar pct={h.pct} low={h.pct < 70} />
          </div>
          {[...h.days].reverse().map((d) => (
            <div key={d.date} className="li">
              <span style={{ textTransform: "capitalize" }}>{fmtDate(d.date)}</span>
              <span className={`chip ${d.total === 0 ? "" : d.taken === d.total ? "ok" : d.taken ? "wa" : "ba"}`}>
                {d.total ? `${d.taken} de ${d.total} tomadas` : "Sin dosis"}
              </span>
            </div>
          ))}
        </>
      )}
    </Card>
  );
}

/** Primer ingreso del paciente: registrar la huella (obligatorio). */
export function RegisterFinger() {
  return (
    <>
      <div style={{ margin: "0 0 12px" }}>
        <h2>Registra tu huella</h2>
        <div className="mut">Hazlo una sola vez, frente al dispensador. Se registra un solo dedo.</div>
      </div>
      <Card>
        <ol className="mut" style={{ margin: "0 0 4px", paddingLeft: 18 }}>
          <li>Ponte frente al dispensador y presiona el botón.</li>
          <li>Escribe aquí el token de 3 dígitos que aparece en su pantalla.</li>
          <li>Sigue las instrucciones de la pantalla: coloca el dedo, retíralo y vuelve a colocarlo.</li>
        </ol>
        <SessionFlow purpose="registro" />
      </Card>
    </>
  );
}

/** Pide el token, lo valida y muestra el estado de la sesión en el dispensador. */
function SessionFlow({ purpose }: { purpose: "dia" | "registro" }) {
  const session = useQuery(api.sessions.mine);
  const device = useQuery(api.tracking.deviceStatus);
  const start = useMutation(api.sessions.start);
  const submit = useMutation(api.sessions.submitToken);
  const cancel = useMutation(api.sessions.cancel);
  const { flash, setFlash, pending, run } = useAction();
  const [token, setToken] = useState("");
  const secs = useSecondsLeft(session?.active ? session.expiresAt : null);

  const live = session && session.purpose === purpose && session.active && secs > 0 ? session : null;
  const last = session && session.purpose === purpose && !session.active ? session : null;

  if (live?.status === "token") {
    return (
      <>
        <FlashBox flash={flash} />
        <div className="fl inf">Escribe el token de 3 dígitos que aparece en la pantalla del dispensador.</div>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            const r = await run(() => submit({ sessionId: live.id, token }));
            if (r) setFlash({ kind: r.ok ? "ok" : "err", text: r.message });
            setToken("");
          }}
        >
          <input className="tk" inputMode="numeric" maxLength={3} placeholder="000" value={token} onChange={(e) => setToken(e.target.value.replace(/\D/g, ""))} required aria-label="Token" />
          <button className="btn p w" disabled={pending || token.length !== 3}>
            Confirmar token
          </button>
        </form>
        <div className="row sp" style={{ marginTop: 8 }}>
          <span className="mut">
            Expira en <b>{secs} s</b> · Intento {live.tries + 1} de 3
          </span>
          <button className="btn s" onClick={() => void run(() => cancel({ sessionId: live.id }))}>
            Cancelar
          </button>
        </div>
      </>
    );
  }
  if (live?.status === "esperando_huella") {
    return (
      <div className="fl ok">
        Token correcto. Coloca tu huella en el dispensador para recibir tus pastillas. Expira en <b>{secs} s</b>.
      </div>
    );
  }
  if (live?.status === "sin_huella") {
    return (
      <div className="fl ok">
        Token correcto. Por el momento el huellero está deshabilitado: el dispensador entregará tus pastillas sin huella.
      </div>
    );
  }
  if (live?.status === "enrolando") {
    return <div className="fl inf">Sigue las instrucciones de la pantalla del dispensador: coloca el dedo, retíralo y vuelve a colocarlo.</div>;
  }

  const startButton = (
    <button
      className="btn p w"
      disabled={pending}
      onClick={() => {
        setFlash(null);
        void run(() => start({ purpose }));
      }}
    >
      {purpose === "dia" ? "Tomar dosis del día" : "Estoy frente al dispensador"}
    </button>
  );

  return (
    <>
      <FlashBox flash={flash} />
      {last?.status === "listo" && purpose === "dia" && <div className="fl ok">Entrega completada.</div>}
      {last && (last.status === "cancelado" || last.status === "expirado") && last.message && (
        <div className="fl err">{last.message}</div>
      )}
      {session?.active && secs === 0 && session.purpose === purpose && <div className="fl err">El token expiró. Pide uno nuevo.</div>}
      {device?.fingerDisabled && (
        <div className="fl inf">
          <b>Aviso:</b> por el momento el huellero está deshabilitado. Excepcionalmente, el token de 3 dígitos habilita la entrega de tus dosis sin huella.
        </div>
      )}
      {device && !device.online && <div className="fl err">El dispensador está desconectado en este momento.</div>}
      {startButton}
      {purpose === "dia" && <p className="hint">Se entregan todas las dosis de hoy que aún no tomaste, incluidas las de más tarde.</p>}
      {purpose === "dia" && <p className="hint">El token aparecerá en la pantalla del dispensador en unos segundos.</p>}
    </>
  );
}
