import { useMutation, useQuery } from "convex/react";
import {
  type SignInWithUsernamePasswordResult,
  useSignInWithUsernamePassword,
} from "@convex-dev/auth/methods/username-password/react";
import { useState } from "react";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { Card, FlashBox } from "./ui";
import { useAction, useSecondsLeft } from "./hooks";

type SignInError = Extract<SignInWithUsernamePasswordResult, { status: "error" }>["userError"];

function signInMessage(e: SignInError): string {
  switch (e.error) {
    case "USER_NOT_FOUND":
    case "INVALID_CREDENTIALS":
    case "PASSWORD_TOO_SHORT":
    case "PASSWORD_TOO_LONG":
    case "PASSWORD_HAS_SURROUNDING_WHITESPACE":
      return "DNI o contraseña incorrectos.";
    case "RATE_LIMITED":
      return `Demasiados intentos. Espera ${Math.ceil(e.retryAfterMs / 1000)} s.`;
    default:
      console.error(e);
      return "No se pudo ingresar. Intenta otra vez.";
  }
}

export function Login() {
  const { signIn, pending } = useSignInWithUsernamePassword(api.auth);
  const [dni, setDni] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [forgot, setForgot] = useState(false);

  return (
    <>
      <div style={{ margin: "10px 0 14px" }}>
        <h1>Dispensador de medicamentos</h1>
        <div className="mut">Ingresa con tu DNI</div>
      </div>
      {forgot ? (
        <ForgotPassword initialDni={dni} onClose={() => setForgot(false)} />
      ) : (
        <Card title="Iniciar sesión">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setError(null);
              const r = await signIn({ username: dni.trim(), password });
              if (r.status !== "complete") setError(signInMessage(r.userError));
            }}
          >
            <label htmlFor="dni">DNI</label>
            <input id="dni" name="username" inputMode="numeric" autoComplete="username" maxLength={8} value={dni} onChange={(e) => setDni(e.target.value.replace(/\D/g, ""))} required />
            <label htmlFor="pw">Contraseña</label>
            <input id="pw" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
            {error && (
              <div className="fl err" style={{ marginTop: 12 }}>
                {error}
              </div>
            )}
            <button className="btn p w" disabled={pending}>
              {pending ? "Ingresando…" : "Ingresar"}
            </button>
          </form>
          <button className="btn s" style={{ marginTop: 10 }} onClick={() => setForgot(true)}>
            Olvidé mi contraseña
          </button>
        </Card>
      )}
    </>
  );
}

/** Recuperación con la huella en el dispensador (solo pacientes con huella). */
function ForgotPassword({ initialDni, onClose }: { initialDni: string; onClose: () => void }) {
  const startReset = useMutation(api.sessions.startReset);
  const completeReset = useMutation(api.sessions.completeReset);
  const { flash, setFlash, pending, run } = useAction();
  const [dni, setDni] = useState(initialDni);
  const [req, setReq] = useState<{ sessionId: Id<"deviceSessions">; secret: string } | null>(null);
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [done, setDone] = useState(false);
  const status = useQuery(api.sessions.resetStatus, req ?? "skip");
  const secs = useSecondsLeft(status?.expiresAt);

  if (done) {
    return (
      <Card title="Contraseña cambiada">
        <p className="mut">Ya puedes ingresar con tu nueva contraseña.</p>
        <button className="btn p w" onClick={onClose}>
          Ir a iniciar sesión
        </button>
      </Card>
    );
  }

  return (
    <Card title="Recuperar contraseña">
      <FlashBox flash={flash} />
      {!req && (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            const r = await run(() => startReset({ dni: dni.trim() }));
            if (r) setReq(r);
          }}
        >
          <p className="mut" style={{ marginTop: 0 }}>
            Ve al dispensador. Escribe tu DNI y luego coloca tu huella en el sensor para comprobar que eres tú.
          </p>
          <label htmlFor="fdni">DNI</label>
          <input id="fdni" inputMode="numeric" maxLength={8} value={dni} onChange={(e) => setDni(e.target.value.replace(/\D/g, ""))} required />
          <button className="btn p w" disabled={pending}>
            Continuar
          </button>
          <p className="hint">Si eres médico o administrador, pide una contraseña temporal al administrador.</p>
        </form>
      )}

      {req && status?.status === "esperando_huella" && secs > 0 && (
        <div className="fl inf">
          Coloca tu huella en el dispensador. Tienes <b>{secs} s</b>.
        </div>
      )}
      {req && status && (status.status === "expirado" || status.status === "cancelado" || (status.status === "esperando_huella" && secs === 0)) && (
        <>
          <div className="fl err">{status.message ?? "El tiempo terminó."}</div>
          <button className="btn" onClick={() => { setReq(null); setFlash(null); }}>
            Intentar otra vez
          </button>
        </>
      )}
      {req && status?.status === "verificado" && (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (pw !== pw2) return setFlash({ kind: "err", text: "Las contraseñas no coinciden." });
            const ok = await run(() => completeReset({ ...req, newPassword: pw }));
            if (ok !== undefined) setDone(true);
          }}
        >
          <div className="fl ok">Huella verificada. Crea tu nueva contraseña.</div>
          <label htmlFor="np">Nueva contraseña (mínimo 10 caracteres)</label>
          <input id="np" type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} required minLength={10} />
          <label htmlFor="np2">Repite la contraseña</label>
          <input id="np2" type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} required />
          <button className="btn p w" disabled={pending}>
            Guardar contraseña
          </button>
        </form>
      )}
      <button className="btn s" style={{ marginTop: 10 }} onClick={onClose}>
        Volver
      </button>
    </Card>
  );
}
