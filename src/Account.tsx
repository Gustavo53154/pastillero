import { useMutation } from "convex/react";
import { useState } from "react";
import { api } from "../convex/_generated/api";
import { Card, FlashBox } from "./ui";
import { useAction } from "./hooks";

/** Primer ingreso: obligatoria antes de usar la web. */
export function InitialPassword() {
  const setInitial = useMutation(api.users.setInitialPassword);
  const { flash, setFlash, pending, run } = useAction();
  const [a, setA] = useState("");
  const [b, setB] = useState("");
  return (
    <>
      <div style={{ margin: "0 0 12px" }}>
        <h2>Cambia tu contraseña</h2>
        <div className="mut">Es tu primer ingreso. Elige una contraseña nueva que solo tú conozcas.</div>
      </div>
      <FlashBox flash={flash} />
      <Card>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (a !== b) return setFlash({ kind: "err", text: "Las contraseñas no coinciden." });
            await run(() => setInitial({ newPassword: a }));
          }}
        >
          <label htmlFor="a">Nueva contraseña (mínimo 10 caracteres)</label>
          <input id="a" type="password" autoComplete="new-password" value={a} onChange={(e) => setA(e.target.value)} required minLength={10} />
          <label htmlFor="b">Repite la contraseña</label>
          <input id="b" type="password" autoComplete="new-password" value={b} onChange={(e) => setB(e.target.value)} required />
          <button className="btn p w" disabled={pending}>
            Guardar contraseña
          </button>
        </form>
      </Card>
    </>
  );
}

export function ChangePassword({ dni, onDone }: { dni: string; onDone: () => void }) {
  const change = useMutation(api.auth.changePassword);
  const { flash, setFlash, pending, run } = useAction();
  const [cur, setCur] = useState("");
  const [a, setA] = useState("");
  const [b, setB] = useState("");
  return (
    <Card title="Cambiar contraseña">
      <FlashBox flash={flash} />
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (a !== b) return setFlash({ kind: "err", text: "Las contraseñas no coinciden." });
          const r = await run(() => change({ currentPassword: cur, newPassword: a }));
          if (!r) return;
          if (r.success) {
            setCur("");
            setA("");
            setB("");
            setFlash({ kind: "ok", text: "Contraseña cambiada." });
            return;
          }
          const err = r.userError;
          const text =
            err.error === "INVALID_CREDENTIALS"
              ? "La contraseña actual no es correcta."
              : err.error === "RATE_LIMITED"
                ? `Demasiados intentos. Espera ${Math.ceil(err.retryAfterMs / 1000)} s.`
                : err.error === "PASSWORD_TOO_SHORT"
                  ? `Usa al menos ${err.minimumLength} caracteres.`
                  : err.error === "PASSWORD_TOO_COMMON"
                    ? "Esa contraseña es muy común. Elige otra."
                    : err.error === "NOT_LOGGED_IN"
                      ? "Tu sesión terminó. Ingresa de nuevo."
                      : "La nueva contraseña no es válida.";
          setFlash({ kind: "err", text });
        }}
      >
        <input name="username" autoComplete="username" value={dni} readOnly style={{ display: "none" }} />
        <label htmlFor="cur">Contraseña actual</label>
        <input id="cur" type="password" autoComplete="current-password" value={cur} onChange={(e) => setCur(e.target.value)} required />
        <label htmlFor="na">Nueva contraseña (mínimo 10 caracteres)</label>
        <input id="na" type="password" autoComplete="new-password" value={a} onChange={(e) => setA(e.target.value)} required minLength={10} />
        <label htmlFor="nb">Repite la nueva contraseña</label>
        <input id="nb" type="password" autoComplete="new-password" value={b} onChange={(e) => setB(e.target.value)} required />
        <div className="row" style={{ marginTop: 12 }}>
          <button className="btn p grow" disabled={pending}>
            Guardar
          </button>
          <button type="button" className="btn" onClick={onDone}>
            Volver
          </button>
        </div>
      </form>
    </Card>
  );
}
