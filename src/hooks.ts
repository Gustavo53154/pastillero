import { ConvexError } from "convex/values";
import { useEffect, useState } from "react";

export type Flash = { kind: "ok" | "err" | "inf"; text: string } | null;

export function errorText(e: unknown): string {
  if (e instanceof ConvexError) {
    const d = e.data as { message?: string } | string;
    if (typeof d === "string") return d;
    if (d?.message) return d.message;
  }
  console.error(e);
  return "Algo salió mal. Intenta otra vez.";
}

/** Ejecuta una mutación mostrando el error o el mensaje de éxito. */
export function useAction() {
  const [flash, setFlash] = useState<Flash>(null);
  const [pending, setPending] = useState(false);
  async function run<T>(fn: () => Promise<T>, okText?: string | ((r: T) => string)): Promise<T | undefined> {
    setPending(true);
    setFlash(null);
    try {
      const r = await fn();
      if (okText) setFlash({ kind: "ok", text: typeof okText === "function" ? okText(r) : okText });
      return r;
    } catch (e) {
      setFlash({ kind: "err", text: errorText(e) });
      return undefined;
    } finally {
      setPending(false);
    }
  }
  return { flash, setFlash, pending, run };
}

/** Segundos que faltan hasta `until` (se actualiza cada segundo). */
export function useSecondsLeft(until: number | null | undefined) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!until) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [until]);
  return until ? Math.max(0, Math.ceil((until - now) / 1000)) : 0;
}

export const pad = (n: number) => String(n).padStart(2, "0");

export function fmtDate(date: string, long = false) {
  return new Date(date + "T12:00:00Z").toLocaleDateString(
    "es-PE",
    long ? { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" } : { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" },
  );
}

export function fmtTime(ms: number) {
  return new Date(ms).toLocaleString("es-PE", {
    timeZone: "America/Lima",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function limaToday() {
  return new Date(Date.now() - 5 * 3600_000).toISOString().slice(0, 10);
}

