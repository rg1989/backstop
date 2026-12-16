import { toast } from "sonner";

export type Model = {
  name: string; model: string | null; url: string; format: string; context: number | null; on: boolean; state: string;
  login: boolean; key: string | null; keySource: "saved" | "shell" | null;
};
export type Preset = { name: string; label: string; url: string; model: string; format: string; needsKey: boolean; keys: string | null; found: "saved" | "shell" | null };
export type Switch = { time: string; model: string; kind: string; why: string; next: string | null };
export type State = { setup: boolean; judge: string | null; place: string; log: Switch[]; presets: Preset[]; models: Model[] };
export type Result = { ok: boolean; why?: string; said?: string | null; ms: number };

export async function post<T = unknown>(action: string, body: object = {}): Promise<T> {
  const res = await fetch(`/backstop/${action}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
    .catch(() => { throw new Error("backstop has stopped. Start it again with: backstop ui"); });
  const value = await res.json();
  if (!res.ok) throw new Error(value.error?.message ?? "That didn't work");
  return value;
}

export const getState = (): Promise<State> => fetch("/backstop/state").then(r => r.json());

// Runs something and shows what went wrong, if anything. True when it worked.
export async function attempt(work: () => Promise<unknown>): Promise<boolean> {
  try { await work(); return true; } catch (e) { toast.error((e as Error).message); return false; }
}

export const testModel = (name: string) => post<Result>("test", { name })
  .then(r => ({ ...r, why: r.why && r.why[0].toUpperCase() + r.why.slice(1) }), (e): Result => ({ ok: false, why: e.message, ms: 0 }));
export const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
export const needsKey = (m: Model) => Boolean(m.key) && !m.keySource;
