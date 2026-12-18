import { AuthLoading, Authenticated, Unauthenticated, useQuery } from "convex/react";
import { useAuthActions } from "@convex-dev/auth/react";
import { useState } from "react";
import { api } from "../convex/_generated/api";
import { Login } from "./Login";
import { InitialPassword, ChangePassword } from "./Account";
import { PatientHome, RegisterFinger } from "./Patient";
import { DoctorHome } from "./Doctor";
import { AdminHome } from "./Admin";
import { Loading } from "./ui";

export default function App() {
  return (
    <>
      <AuthLoading>
        <Loading />
      </AuthLoading>
      <Unauthenticated>
        <Login />
      </Unauthenticated>
      <Authenticated>
        <Home />
      </Authenticated>
    </>
  );
}

const ROLE = { admin: "Administrador", medico: "Médico", paciente: "Paciente" } as const;

function Home() {
  const me = useQuery(api.users.me);
  const device = useQuery(api.tracking.deviceStatus);
  const { signOut } = useAuthActions();
  const [account, setAccount] = useState(false);

  if (me === undefined || device === undefined) return <Loading />;
  if (me === null) {
    return (
      <div className="card">
        <p>Tu cuenta no está activa. Habla con el administrador.</p>
        <button className="btn" onClick={() => void signOut()}>
          Salir
        </button>
      </div>
    );
  }

  let body;
  if (me.mustChangePassword) body = <InitialPassword />;
  else if (me.role === "paciente" && !me.hasFinger && !device.fingerDisabled) body = <RegisterFinger />;
  else if (account) body = <ChangePassword dni={me.dni} onDone={() => setAccount(false)} />;
  else if (me.role === "paciente") body = <PatientHome />;
  else if (me.role === "medico") body = <DoctorHome />;
  else body = <AdminHome />;

  return (
    <>
      <div className="row sp" style={{ margin: "4px 0 12px" }}>
        <div>
          <h1>Dispensador</h1>
          <div className="mut">
            {me.name} · {ROLE[me.role]}
            {me.doctorName ? ` · ${me.doctorName}` : ""}
          </div>
        </div>
        <div className="row">
          {!me.mustChangePassword && (
            <button className="btn s" onClick={() => setAccount(!account)}>
              {account ? "Volver" : "Mi cuenta"}
            </button>
          )}
          <button className="btn s" onClick={() => void signOut()}>
            Salir
          </button>
        </div>
      </div>
      {body}
    </>
  );
}
