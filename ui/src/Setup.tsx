// The first-run setup: connect your models, put them in order, start.
import { useEffect, useState } from "react";
import { ArrowLeft, Check, Loader2, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { attempt, needsKey, post, seconds, testModel, type Model, type Preset, type Result, type State } from "./api";
import { ModelDialog } from "./ModelDialog";
import { Command, GetKey, JudgeSelect, KeyInput, Status } from "./parts";
import { SortableList } from "./SortableList";

type Option = { id: string; label: string; model?: Model; preset?: Preset; login: boolean };

function options(state: State): Option[] {
  const login = state.models.find(m => m.login), byName = (n: string) => state.models.find(m => m.name === n && !m.login);
  return [
    { id: login?.name ?? "claude", label: "Claude", model: login, login: true },
    ...state.presets.map(p => ({ id: p.name, label: p.label, model: byName(p.name), preset: p, login: false })),
    ...state.models.filter(m => !m.login && !state.presets.some(p => p.name === m.name)).map(m => ({ id: m.name, label: m.name, model: m, login: false })),
  ];
}

const hasKey = (o: Option) => o.login || (o.model ? !needsKey(o.model) : Boolean(o.preset?.found));

export function Setup({ state, refresh, onDone }: { state: State; refresh: () => Promise<void>; onDone: () => void }) {
  const [step, setStep] = useState(0);
  return (
    <main className="mx-auto flex min-h-svh max-w-xl flex-col justify-center gap-4 px-4 py-8">
      <ol className="flex items-center gap-2 text-xs">
        {["Connect", "Order", "Start"].map((name, i) => (
          <li key={name} aria-current={i === step ? "step" : undefined} className={cn("flex items-center gap-1.5", i === step ? "font-medium" : "text-muted-foreground")}>
            {i > 0 && <span className="mr-0.5 h-px w-6 bg-border" />}
            <span className={cn("grid size-5 place-items-center rounded-full border tabular-nums", i === step && "border-primary bg-primary text-primary-foreground", i < step && "border-good text-good")}>{i < step ? <Check className="size-3" /> : i + 1}</span>{name}
          </li>
        ))}
        {step < 2 && <li className="ml-auto"><Button variant="ghost" size="xs" onClick={() => attempt(() => post("setup", { done: true })).then(refresh).then(onDone)}>Skip setup</Button></li>}
      </ol>
      {step === 0 && <Connect state={state} refresh={refresh} next={() => setStep(1)} />}
      {step === 1 && <Order state={state} refresh={refresh} back={() => setStep(0)} next={() => attempt(() => post("setup", { done: true })).then(ok => ok && setStep(2))} />}
      {step === 2 && <Start onDone={() => refresh().then(onDone)} />}
    </main>
  );
}

const Heading = ({ title, text }: { title: string; text: string }) => (
  <div><h1 className="text-lg font-semibold tracking-tight">{title}</h1><p className="text-sm text-muted-foreground">{text}</p></div>
);

function Connect({ state, refresh, next }: { state: State; refresh: () => Promise<void>; next: () => void }) {
  const rows = options(state);
  const [picked, setPicked] = useState(() => new Set(rows.filter(o => state.setup ? o.model?.on && hasKey(o) : o.login || (o.preset?.needsKey && hasKey(o)) || (!o.preset && o.model?.on && hasKey(o))).map(o => o.id)));
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [changing, setChanging] = useState<string | null>(null);
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const [results, setResults] = useState<Record<string, Result | "testing">>({});
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    let first = true;
    const ask = () => post<{ signedIn: boolean | null }>("claude-status").then(r => {
      setSignedIn(r.signedIn);
      if (first && r.signedIn === false) pick(rows[0].id, false);
      first = false;
    }, () => {});
    ask();
    window.addEventListener("focus", ask); // you may have signed in meanwhile
    return () => window.removeEventListener("focus", ask);
  }, []);

  const clear = (id: string) => setResults(({ [id]: _, ...rest }) => rest);
  const pick = (id: string, on: boolean) => { clear(id); setPicked(old => { const s = new Set(old); if (on) s.add(id); else s.delete(id); return s; }); };
  const type = (id: string, value: string) => { setTyped(old => ({ ...old, [id]: value })); pick(id, value.trim() !== "" || hasKey(rows.find(o => o.id === id)!)); };
  const value = (id: string) => typed[id]?.trim() ?? "";
  const isLocal = (o: Option) => o.preset?.needsKey === false;
  const incomplete = (o: Option) => picked.has(o.id) && !value(o.id) && (isLocal(o) ? !o.model : !hasKey(o));

  const failed = rows.some(o => { const r = results[o.id]; return picked.has(o.id) && r && r !== "testing" && !r.ok; });
  const ready = picked.size > 0 && !rows.some(incomplete);

  async function go() {
    if (failed) return next();
    setBusy(true);
    const saved = await attempt(async () => {
      for (const o of rows) {
        const v = value(o.id);
        if (!picked.has(o.id)) {
          if (o.model && !state.setup && o.preset && needsKey(o.model)) await post("remove", { name: o.id }); // came with backstop, never used
          else if (o.model?.on) await post("on", { name: o.id, on: false });
          continue;
        }
        if (!o.model) await post("add", { preset: o.login ? "claude" : o.id, ...(v && (isLocal(o) ? { model: v } : { apiKey: v })) });
        else {
          if (v) await post("key", { name: o.id, value: v });
          if (!o.model.on) await post("on", { name: o.id, on: true });
        }
      }
    });
    await refresh();
    if (!saved) return setBusy(false);
    setTyped({});
    setChanging(null);
    const ask = rows.filter(o => picked.has(o.id) && !o.login);
    setResults(Object.fromEntries(ask.map(o => [o.id, "testing"])));
    const all = await Promise.all(ask.map(async o => { const r = await testModel(o.id); setResults(old => ({ ...old, [o.id]: r })); return r; }));
    setBusy(false);
    if (all.every(r => r.ok)) next();
  }

  const side = (o: Option) => {
    const r = results[o.id];
    if (r === "testing") return <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"><Loader2 className="size-3 animate-spin" />Testing</span>;
    const editable = !o.login && !isLocal(o);
    const change = editable && changing !== o.id && <Button variant="ghost" size="xs" className="font-normal text-muted-foreground" disabled={busy} onClick={() => setChanging(o.id)}>Change key</Button>;
    if (changing !== o.id && r) return <>{change}<Status tone={r.ok ? "good" : "bad"}>{r.ok ? `Works, ${seconds(r.ms)}` : r.why}</Status></>;
    if (o.login) return signedIn === false ? <Command text="claude auth login" /> : <Status tone="good">{signedIn ? "Signed in" : "Uses your Claude sign-in"}</Status>;
    if (isLocal(o)) return o.model ? <Status tone="good">{o.model.model}</Status>
      : <Input className="w-52 text-xs" aria-label="Ollama model" placeholder="Model name, if you use it" value={typed[o.id] ?? ""} onChange={e => type(o.id, e.target.value)} />;
    if (hasKey(o) && changing !== o.id) return <>{change}<Status tone="good">{(o.model?.keySource ?? o.preset?.found) === "shell" ? "Key found in your shell" : o.model && !o.model.key ? "No key needed" : "Key saved"}</Status></>;
    return <><GetKey url={o.preset?.keys ?? null} /><KeyInput className="w-52" aria-label={`API key for ${o.label}`} placeholder="Paste API key" autoFocus={changing === o.id} value={typed[o.id] ?? ""} onChange={v => type(o.id, v)} /></>;
  };

  return <>
    <Heading title="Connect your models" text="Tick the ones you want to use and paste any missing keys." />
    <ul className="overflow-hidden rounded-xl border bg-card">
      {rows.map(o => {
        const r = results[o.id];
        return (
          <li key={o.id} className="border-b px-3 last:border-b-0">
            <div className="flex min-h-11 flex-wrap items-center gap-2.5 py-1.5">
              <Checkbox id={`use-${o.id}`} checked={picked.has(o.id)} disabled={busy} onCheckedChange={on => pick(o.id, on === true)} />
              <label htmlFor={`use-${o.id}`} className="flex-1 text-sm font-medium whitespace-nowrap">{o.label}</label>
              <div className="flex items-center gap-2.5">{side(o)}</div>
            </div>
            {r && r !== "testing" && !r.ok && r.said && <p className="pb-2 pl-6.5 text-xs text-muted-foreground">{r.said}</p>}
          </li>
        );
      })}
    </ul>
    <div className="flex items-center gap-2">
      <Button variant="ghost" disabled={busy} onClick={() => setAdding(true)}><Plus />Another provider</Button>
      <span className="ml-auto truncate text-xs text-muted-foreground">{failed ? "Fix it, untick it, or go on without it working." : `Keys are kept in ${state.place}.`}</span>
      <Button disabled={!ready || busy} variant={failed ? "outline" : "default"} onClick={go}>{busy && <Loader2 className="animate-spin" />}{busy ? "Testing" : failed ? "Continue anyway" : "Continue"}</Button>
    </div>
    {adding && <ModelDialog custom state={state} model={null} refresh={async () => { const before = new Set(state.models.map(m => m.name)); await refresh(); const now = await fetch("/backstop/state").then(r => r.json()) as State; now.models.filter(m => !before.has(m.name)).forEach(m => pick(m.name, true)); }} onClose={() => setAdding(false)} />}
  </>;
}

function Order({ state, refresh, back, next }: { state: State; refresh: () => Promise<void>; back: () => void; next: () => void }) {
  const on = state.models.filter(m => m.on), off = state.models.filter(m => !m.on).map(m => m.name);
  const save = async (names: string[]) => { const ok = await attempt(() => post("order", { names: [...names, ...off] })); await refresh(); return ok; };
  return <>
    <Heading title="Put them in order" text={on.length > 1 ? "The first one does the work. If it refuses, the next one takes over. Drag to change." : "With one model there is nothing to fall back to. Go back to add another."} />
    <div className="overflow-hidden rounded-xl border bg-card">
      <SortableList names={on.map(m => m.name)} onOrder={save}>
        {name => {
          const m = on.find(x => x.name === name);
          return <><span className="text-sm font-medium">{name}</span><span className="truncate font-mono text-xs text-muted-foreground">{m?.model ?? "your Claude sign-in"}</span></>;
        }}
      </SortableList>
    </div>
    <div className="flex items-center gap-3 rounded-xl border bg-card px-3 py-2">
      <div className="min-w-0 flex-1"><p className="text-sm font-medium">Catch polite refusals</p><p className="text-xs text-muted-foreground">A model can also read suspicious replies. That catches more than wording alone.</p></div>
      <JudgeSelect state={state} refresh={refresh} />
    </div>
    <div className="flex items-center justify-between">
      <Button variant="ghost" onClick={back}><ArrowLeft />Back</Button>
      <Button onClick={next}>Finish</Button>
    </div>
  </>;
}

const Start = ({ onDone }: { onDone: () => void }) => <>
  <Heading title="Ready" text={`${location.hash === "#claude" ? "Claude Code is opening in your terminal. " : ""}Use this command instead of claude from now on.`} />
  <div className="flex items-center justify-between rounded-xl border bg-card p-3"><Command text="backstop claude" /><Button onClick={onDone}>Open settings</Button></div>
</>;
