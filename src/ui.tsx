import { useState, type ReactNode } from "react";
import { fmtDate, type Flash } from "./hooks";

export function FlashBox({ flash }: { flash: Flash }) {
  if (!flash) return null;
  return <div className={`fl ${flash.kind}`}>{flash.text}</div>;
}

export function Card({ title, children, right }: { title?: string; children: ReactNode; right?: ReactNode }) {
  return (
    <div className="card">
      {(title || right) && (
        <div className="row sp" style={{ marginBottom: 8 }}>
          {title ? <h2 style={{ margin: 0 }}>{title}</h2> : <span />}
          {right}
        </div>
      )}
      {children}
    </div>
  );
}

export function Tabs<K extends string>({ tabs, value, onChange }: { tabs: Array<[K, string]>; value: K; onChange: (k: K) => void }) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map(([k, label]) => (
        <button key={k} role="tab" aria-selected={value === k} className={`tab ${value === k ? "on" : ""}`} onClick={() => onChange(k)}>
          {label}
        </button>
      ))}
    </div>
  );
}

export function Loading() {
  return <p className="mut">Cargando…</p>;
}

export function Bar({ pct, low }: { pct: number; low?: boolean }) {
  return (
    <div className={`bar ${low ? "lo" : ""}`}>
      <i style={{ width: `${Math.max(0, Math.min(100, pct))}%` }} />
    </div>
  );
}

export function WeekGrid({ days }: { days: Array<{ date: string; total: number; taken: number }> }) {
  return (
    <div className="days">
      {days.map((d) => {
        const tone = d.total === 0 ? "in" : d.taken === d.total ? "ok" : d.taken ? "wa" : "ba";
        return (
          <div key={d.date}>
            {fmtDate(d.date).slice(0, 3)}
            <b style={{ background: `var(--${tone === "in" ? "in" : tone + "bg"})`, color: `var(--${tone === "in" ? "tx2" : tone})` }}>
              {d.total ? `${d.taken}/${d.total}` : "-"}
            </b>
          </div>
        );
      })}
    </div>
  );
}

/** Muestra una contraseña temporal una sola vez, con botón para copiar. */
export function TempPassword({ name, password, onClose }: { name: string; password: string; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="fl ok">
      <div>
        Contraseña temporal de <b>{name}</b>:
      </div>
      <div className="row sp" style={{ marginTop: 6 }}>
        <span className="secret">{password}</span>
        <span className="row">
          <button
            className="btn s"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(password);
                setCopied(true);
              } catch {
                setCopied(false);
              }
            }}
          >
            {copied ? "Copiada" : "Copiar"}
          </button>
          <button className="btn s" onClick={onClose}>
            Listo
          </button>
        </span>
      </div>
      <div className="hint">Entrégala a la persona. Al ingresar por primera vez tendrá que cambiarla. No se volverá a mostrar.</div>
    </div>
  );
}
