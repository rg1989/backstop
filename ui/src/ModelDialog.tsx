// Adds a model, or edits one that is on the list.
import { useState, type FormEvent, type ReactNode } from "react";
import { ChevronRight, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { attempt, post, seconds, testModel, type Model, type State } from "./api";
import { GetKey, KeyInput } from "./parts";

const Field = ({ id, label, aside, children }: { id: string; label: string; aside?: ReactNode; children: ReactNode }) => (
  <div className="grid gap-1.5">
    <div className="flex items-center justify-between"><Label htmlFor={id} className="text-xs">{label}</Label>{aside}</div>
    {children}
  </div>
);

type Props = { state: State; model: Model | null; onClose: () => void; onRemove?: () => void; refresh: () => Promise<void>; custom?: boolean };

export function ModelDialog({ state, model, onClose, onRemove, refresh, custom }: Props) {
  const free = (name: string) => { let n = name, i = 2; while (state.models.some(m => m.name === n)) n = `${name}-${i++}`; return n; };
  const from = (id: string) => {
    const p = state.presets.find(x => x.name === id);
    return { name: p ? free(p.name) : "", model: p?.model ?? "", url: p?.url ?? "", format: p?.format ?? "openai", context: "" };
  };
  const first = custom ? "custom" : state.presets.find(p => !state.models.some(m => m.name === p.name))?.name ?? "custom";
  const [preset, setPreset] = useState(first);
  const [v, setV] = useState(model ? { name: model.name, model: model.model ?? "", url: model.url, format: model.format, context: model.context ? String(model.context) : "" } : from(first));
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [more, setMore] = useState(!model && first === "custom");
  const set = (k: keyof typeof v) => (value: string) => setV(old => ({ ...old, [k]: value }));

  const known = model ? state.presets.find(p => new URL(p.url).host === new URL(model.url).host) : state.presets.find(p => p.name === preset);
  const source = model ? model.keySource : known?.found;
  const hint = source === "saved" ? "Saved. Paste a new key to replace it" : source === "shell" ? `Using ${model?.key ?? "the key"} from your shell` : known?.needsKey === false ? "Not needed" : "Paste your key";

  const choose = (id: string) => { setPreset(id); setV(from(id)); setMore(id === "custom"); };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    const fields = { ...v, name: v.name.trim(), model: v.model.trim(), url: v.url.trim(), context: v.context ? Number(v.context) : null }, key = apiKey.trim() || undefined;
    const ok = await attempt(() => model ? post("edit", { name: model.name, changes: fields, apiKey: key }) : post("add", { ...(preset !== "custom" && { preset }), ...fields, apiKey: key }));
    await refresh();
    setBusy(false);
    if (!ok) return;
    onClose();
    if (!key && !source && known?.needsKey !== false) return;
    const t = toast.loading(`Testing ${fields.name}`), r = await testModel(fields.name);
    if (r.ok) toast.success(`${fields.name} works (${seconds(r.ms)})`, { id: t });
    else toast.error(`${fields.name}: ${r.why}`, { id: t, description: r.said });
  };

  return (
    <Dialog open onOpenChange={open => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{model ? `Edit ${model.name}` : "Add a model"}</DialogTitle>
          <DialogDescription className="sr-only">Name, model, API key and address</DialogDescription>
        </DialogHeader>
        <form onSubmit={save} className="grid gap-3.5">
          {!model && (
            <Field id="provider" label="Provider">
              <Select value={preset} onValueChange={choose}>
                <SelectTrigger id="provider" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {state.presets.map(p => <SelectItem key={p.name} value={p.name}>{p.label}</SelectItem>)}
                  <SelectItem value="custom">Any other provider</SelectItem>
                </SelectContent>
              </Select>
            </Field>
          )}
          <div className="grid grid-cols-2 gap-3">
            <Field id="name" label="Name"><Input id="name" required value={v.name} onChange={e => set("name")(e.target.value)} placeholder="my-model" /></Field>
            <Field id="model" label="Model"><Input id="model" required value={v.model} onChange={e => set("model")(e.target.value)} placeholder="Model id" /></Field>
          </div>
          <Field id="key" label="API key" aside={model?.keySource === "saved"
            ? <button type="button" className="text-xs text-destructive hover:underline" onClick={() => attempt(() => post("key", { name: model.name, value: null })).then(refresh).then(onClose)}>Delete saved key</button>
            : <GetKey url={known?.keys ?? null} />}>
            <KeyInput id="key" value={apiKey} onChange={setApiKey} placeholder={hint} />
          </Field>
          <button type="button" aria-expanded={more} onClick={() => setMore(!more)} className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
            <ChevronRight className={`size-3 transition-transform ${more ? "rotate-90" : ""}`} />Address, format and size
          </button>
          {more && <>
            <Field id="url" label="Address"><Input id="url" required value={v.url} onChange={e => set("url")(e.target.value)} placeholder="https://api.example.com/v1" /></Field>
            <div className="grid grid-cols-2 gap-3">
              <Field id="format" label="Format">
                <Select value={v.format} onValueChange={set("format")}>
                  <SelectTrigger id="format" className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value="openai">OpenAI</SelectItem><SelectItem value="claude">Claude</SelectItem></SelectContent>
                </Select>
              </Field>
              <Field id="context" label="Most tokens it can read"><Input id="context" inputMode="numeric" pattern="[0-9]*" value={v.context} onChange={e => set("context")(e.target.value)} placeholder="No limit" /></Field>
            </div>
          </>}
          <div className="flex items-center gap-2 pt-1">
            {model && onRemove && <Button type="button" variant="destructive" onClick={onRemove}>Remove</Button>}
            <Button type="button" variant="ghost" className="ml-auto" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={busy}>{busy && <Loader2 className="animate-spin" />}{model ? "Save" : "Add"}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
