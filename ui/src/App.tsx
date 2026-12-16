import { useCallback, useEffect, useState } from "react";
import { ArrowRight, KeyRound, Loader2, Pencil, Plus, Redo2, Trash2, Zap } from "lucide-react";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { attempt, getState, needsKey, post, seconds, testModel, type Model, type Result, type State } from "./api";
import { ModelDialog } from "./ModelDialog";
import { Card, Command, JudgeSelect, Status, Tip } from "./parts";
import { Setup } from "./Setup";
import { SortableList } from "./SortableList";

type Ask = { title: string; text: string; button: string; run: () => Promise<unknown> };

export function App() {
  const [state, setState] = useState<State | null>(null);
  const [stopped, setStopped] = useState(false);
  const [setup, setSetup] = useState<boolean | null>(null);
  const refresh = useCallback(() => getState().then(s => {
    setState(s);
    setStopped(false);
    setSetup(old => old ?? (!s.setup || location.hash === "#setup"));
  }, () => setStopped(true)), []);
  useEffect(() => { refresh(); const t = setInterval(refresh, 2000); return () => clearInterval(t); }, [refresh]);

  return <>
    {stopped && <p role="alert" className="border-b bg-warn/10 px-4 py-2 text-center text-xs text-warn">backstop has stopped, so changes can't be saved. Start it again with: backstop ui</p>}
    {state && (setup ? <Setup state={state} refresh={refresh} onDone={() => { history.replaceState(null, "", "/"); setSetup(false); }} /> : <Settings state={state} refresh={refresh} runSetup={() => setSetup(true)} />)}
  </>;
}

function Settings({ state, refresh, runSetup }: { state: State; refresh: () => Promise<void>; runSetup: () => void }) {
  const [editing, setEditing] = useState<string | null>(null); // a name, or "" for a new one
  const [ask, setAsk] = useState<Ask | null>(null);
  const [tests, setTests] = useState<Record<string, Result | "testing">>({});
  const save = (action: string, body: object) => attempt(() => post(action, body)).then(async ok => { await refresh(); return ok; });

  const test = async (name: string) => {
    setTests(old => ({ ...old, [name]: "testing" }));
    const result = await testModel(name);
    setTests(old => ({ ...old, [name]: result }));
  };
  const remove = (m: Model) => {
    const last = m.keySource === "saved" && !state.models.some(o => o.name !== m.name && o.key === m.key);
    setAsk({ title: `Remove ${m.name}?`, text: last ? "Its saved API key is deleted too." : "You can add it again later.", button: "Remove", run: () => save("remove", { name: m.name }) });
  };
  const edited = state.models.find(m => m.name === editing);

  return (
    <main className="mx-auto grid max-w-2xl gap-3 px-4 py-6">
      <div className="flex items-center gap-2">
        <Redo2 className="size-4 text-primary" strokeWidth={2.5} /><h1 className="text-sm font-semibold tracking-tight">backstop</h1>
        <div className="ml-auto"><Command text="backstop claude" /></div>
      </div>

      <Card title="Models" hint="Tried from the top down" action={<Button size="sm" variant="outline" onClick={() => setEditing("")}><Plus />Add model</Button>}>
        {state.models.length === 0 && <p className="p-3 text-sm text-muted-foreground">No models yet.</p>}
        <SortableList names={state.models.map(m => m.name)} onOrder={names => save("order", { names })}>
          {name => {
            const m = state.models.find(x => x.name === name);
            if (!m) return null;
            return <>
              <span className={cn("flex min-w-0 flex-1 items-baseline gap-2", !m.on && "opacity-50")}>
                <span className="text-sm font-medium whitespace-nowrap">{m.name}</span>
                <span className="truncate font-mono text-xs text-muted-foreground">{m.model ?? "your Claude sign-in"}</span>
              </span>
              {m.keySource && <Tip text={m.keySource === "saved" ? `Key saved in ${state.place}` : `Key from your shell: ${m.key}`}><KeyRound tabIndex={0} aria-label="Where the key is from" className="size-3.5 text-muted-foreground" /></Tip>}
              <ModelStatus m={m} result={tests[name]} addKey={() => setEditing(name)} />
              <div className="flex w-[3.5rem] shrink-0 items-center justify-end">
                {m.login
                  ? <Tip text="Remove"><Button variant="ghost" size="icon-sm" aria-label={`Remove ${name}`} onClick={() => remove(m)}><Trash2 className="text-muted-foreground" /></Button></Tip>
                  : <>
                    <Tip text="Test"><Button variant="ghost" size="icon-sm" aria-label={`Test ${name}`} disabled={needsKey(m) || tests[name] === "testing"} onClick={() => test(name)}><Zap className="text-muted-foreground" /></Button></Tip>
                    <Tip text="Edit"><Button variant="ghost" size="icon-sm" aria-label={`Edit ${name}`} onClick={() => setEditing(name)}><Pencil className="text-muted-foreground" /></Button></Tip>
                  </>}
              </div>
              <Switch size="sm" checked={m.on} aria-label={`Use ${name}`} onCheckedChange={on => save("on", { name, on })} />
            </>;
          }}
        </SortableList>
      </Card>

      <Card title="Settings">
        <Line title="Catch polite refusals" text="A model can also read suspicious replies. That catches more than wording alone."><JudgeSelect state={state} refresh={refresh} /></Line>
        <Line title="API keys" text={`Saved in ${state.place}. Keys in your shell work too.`} />
        <Line title="Setup" text="Connect and order your models step by step."><Button size="sm" variant="outline" onClick={runSetup}>Run again</Button></Line>
      </Card>

      <Card title="Recent switches" action={state.log.length > 0 && <Button size="sm" variant="ghost" onClick={() => setAsk({ title: "Clear the history?", text: "The list of recent switches is deleted.", button: "Clear", run: () => save("clear-log", {}) })}>Clear</Button>}>
        {state.log.length === 0 ? <p className="px-3 py-2.5 text-xs text-muted-foreground">No model has been switched yet.</p> : (
          <ul className="max-h-64 overflow-y-auto">
            {state.log.map((e, i) => (
              <li key={i} className="flex h-8 items-center gap-2 border-b px-3 text-xs last:border-b-0">
                <span className="w-28 shrink-0 text-muted-foreground tabular-nums">{new Date(e.time).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</span>
                <span className="font-medium whitespace-nowrap">{e.model}</span><ArrowRight className="size-3 shrink-0 text-muted-foreground" />
                <span className={cn("font-medium whitespace-nowrap", !e.next && "text-destructive")}>{e.next ?? "no model left"}</span>
                <span className="ml-auto truncate text-muted-foreground">{e.why}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {editing !== null && (editing === "" || edited) && <ModelDialog state={state} model={edited ?? null} refresh={refresh} onClose={() => setEditing(null)} onRemove={() => { setEditing(null); remove(edited!); }} />}
      <AlertDialog open={ask !== null} onOpenChange={open => !open && setAsk(null)}>
        <AlertDialogContent>
          <AlertDialogHeader><AlertDialogTitle>{ask?.title}</AlertDialogTitle><AlertDialogDescription>{ask?.text}</AlertDialogDescription></AlertDialogHeader>
          <AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction variant="destructive" onClick={() => ask?.run()}>{ask?.button}</AlertDialogAction></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </main>
  );
}

function ModelStatus({ m, result, addKey }: { m: Model; result?: Result | "testing"; addKey: () => void }) {
  if (result === "testing") return <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"><Loader2 className="size-3 animate-spin" />Testing</span>;
  if (needsKey(m)) return <Button size="xs" variant="outline" className="text-warn" onClick={addKey}>Add key</Button>;
  if (result) return <Status tone={result.ok ? "good" : "bad"} title={result.said}>{result.ok ? `Works, ${seconds(result.ms)}` : result.why}</Status>;
  return m.on ? <Status tone="good">Ready</Status> : <Status tone="off">Off</Status>;
}

const Line = ({ title, text, children }: { title: string; text: string; children?: React.ReactNode }) => (
  <div className="flex min-h-12 items-center gap-3 border-b px-3 py-2 last:border-b-0">
    <div className="min-w-0 flex-1"><p className="text-sm font-medium">{title}</p><p className="text-xs text-muted-foreground">{text}</p></div>{children}
  </div>
);
