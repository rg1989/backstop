// Pieces used by both the settings page and the setup.
import { useState, type ReactNode } from "react";
import { Check, Copy, ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { attempt, needsKey, post, type State } from "./api";

export const Card = ({ title, hint, action, children }: { title: string; hint?: string; action?: ReactNode; children: ReactNode }) => (
  <section className="overflow-hidden rounded-xl border bg-card">
    <header className="flex h-10 items-center gap-2 border-b px-3">
      <h2 className="text-sm font-medium">{title}</h2>
      {hint && <span className="truncate text-xs text-muted-foreground">{hint}</span>}
      <div className="ml-auto flex items-center gap-1">{action}</div>
    </header>
    {children}
  </section>
);

const tones = { good: "text-good", warn: "text-warn", bad: "text-destructive", off: "text-muted-foreground" };
export type Tone = keyof typeof tones;

export const Status = ({ tone, children, title }: { tone: Tone; children: ReactNode; title?: string | null }) => {
  const label = <span className={cn("inline-flex items-center gap-1.5 text-xs whitespace-nowrap", tones[tone])}><span className="size-1.5 rounded-full bg-current" />{children}</span>;
  return title ? <Tip text={title}>{label}</Tip> : label;
};

export const Tip = ({ text, children }: { text: string; children: ReactNode }) => (
  <Tooltip><TooltipTrigger asChild>{children}</TooltipTrigger><TooltipContent className="max-w-xs">{text}</TooltipContent></Tooltip>
);

export function Command({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => attempt(async () => {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  });
  return (
    <span className="inline-flex h-7 items-center gap-1 rounded-md border bg-muted/50 pr-0.5 pl-2 font-mono text-xs">
      {text}
      <Button variant="ghost" size="icon-xs" aria-label={`Copy ${text}`} onClick={copy}>{copied ? <Check className="text-good" /> : <Copy />}</Button>
    </span>
  );
}

export const KeyInput = ({ value, onChange, className, ...rest }: Omit<React.ComponentProps<"input">, "onChange" | "value"> & { value: string; onChange: (v: string) => void }) => (
  <Input type="password" autoComplete="off" spellCheck={false} data-1p-ignore data-lpignore="true" className={cn("font-mono text-xs placeholder:font-sans", className)}
    value={value} onChange={e => onChange(e.target.value)} {...rest} />
);

export const GetKey = ({ url }: { url: string | null }) => url && (
  <a href={url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs whitespace-nowrap text-primary hover:underline">Get a key<ExternalLink className="size-3" /></a>
);

export function JudgeSelect({ state, refresh }: { state: State; refresh: () => Promise<void> }) {
  const set = (v: string) => attempt(() => post("judge", { name: v === "-" ? null : v })).then(refresh);
  return (
    <Select value={state.judge ?? "-"} onValueChange={set}>
      <SelectTrigger size="sm" aria-label="Who checks for polite refusals"><SelectValue /></SelectTrigger>
      <SelectContent>
        <SelectItem value="-">Wording only</SelectItem>
        {state.models.filter(m => m.model && (!needsKey(m) || m.name === state.judge)).map(m => <SelectItem key={m.name} value={m.name}>{m.name}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}
