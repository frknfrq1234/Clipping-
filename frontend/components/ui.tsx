"use client";
import * as Dialog from "@radix-ui/react-dialog";
import { AlertTriangle, Check, CircleAlert, Info, Loader2, X } from "lucide-react";
import Link from "next/link";
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import { errorText } from "@/lib/api";

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

const variants = {
  primary: "bg-accent text-white hover:bg-accent-hover",
  secondary: "border border-line bg-raised text-ink hover:border-line-strong",
  ghost: "text-muted hover:bg-raised hover:text-ink",
  danger: "bg-bad-soft text-bad hover:brightness-110",
};
type Variant = keyof typeof variants;
const buttonClass = (v: Variant, size: "sm" | "md", className?: string) =>
  cx("inline-flex shrink-0 items-center justify-center gap-2 rounded-xl font-medium transition-[background,border,filter,transform] duration-150 active:scale-[0.98] disabled:pointer-events-none disabled:opacity-50", size === "sm" ? "min-h-9 px-3 text-sm pointer-coarse:min-h-11" : "min-h-11 px-4 text-[15px]", variants[v], className);

export function Button({ variant = "secondary", size = "md", busy, className, children, ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: "sm" | "md"; busy?: boolean }) {
  return (
    <button type="button" {...p} disabled={p.disabled || busy} aria-busy={busy || undefined} className={buttonClass(variant, size, className)}>
      {busy && <Loader2 className="size-4 animate-spin" aria-hidden />}
      {children}
    </button>
  );
}
export function LinkButton({ href, variant = "secondary", size = "md", className, children, download }: { href: string; variant?: Variant; size?: "sm" | "md"; className?: string; children: ReactNode; download?: boolean }) {
  const c = buttonClass(variant, size, className);
  return href.startsWith("/api") || href.startsWith("http") ? <a href={href} download={download || undefined} className={c} {...(href.startsWith("http") ? { target: "_blank", rel: "noreferrer" } : {})}>{children}</a> : <Link href={href} className={c}>{children}</Link>;
}
export function IconButton({ label, className, children, ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button type="button" aria-label={label} title={label} {...p} className={cx("grid size-9 shrink-0 place-items-center rounded-lg text-muted transition-colors hover:bg-raised hover:text-ink disabled:opacity-40 pointer-coarse:size-11", className)}>
      {children}
    </button>
  );
}

export function Field({ label, hint, error, children }: { label: string; hint?: ReactNode; error?: string | null; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-sm font-medium">{label}</label>
      {children(id)}
      {error ? <p role="alert" className="mt-1.5 text-sm text-bad">{error}</p> : hint ? <p className="mt-1.5 text-sm text-muted">{hint}</p> : null}
    </div>
  );
}

export function Switch({ checked, onChange, label, hint, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: ReactNode; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={checked} disabled={disabled} onClick={() => onChange(!checked)} className="flex min-h-11 w-full items-center justify-between gap-4 text-left disabled:opacity-50">
      <span>
        <span className="block text-[15px]">{label}</span>
        {hint && <span className="mt-0.5 block text-sm text-muted">{hint}</span>}
      </span>
      <span className={cx("relative h-6 w-10 shrink-0 rounded-full transition-colors", checked ? "bg-accent" : "bg-line-strong")}>
        <span className={cx("absolute top-1 left-1 size-4 rounded-full bg-white transition-transform", checked && "translate-x-4")} />
      </span>
    </button>
  );
}

export function Slider({ label, value, min, max, step = 1, format, onChange }: { label: string; value: number; min: number; max: number; step?: number; format?: (v: number) => string; onChange: (v: number) => void }) {
  const id = useId();
  return (
    <div>
      <div className="flex justify-between text-sm"><label htmlFor={id}>{label}</label><output className="tabular-nums text-muted">{format ? format(value) : value}</output></div>
      <input id={id} type="range" min={min} max={max} step={step} value={value} style={{ "--fill": `${((value - min) / (max - min)) * 100}%` } as React.CSSProperties} onChange={(e) => onChange(Number(e.target.value))} />
    </div>
  );
}

export function Segmented<T extends string>({ label, value, options, onChange, className }: { label: string; value: T; options: { value: T; label: ReactNode }[]; onChange: (v: T) => void; className?: string }) {
  return (
    <div role="radiogroup" aria-label={label} className={cx("flex gap-1 rounded-xl border border-line bg-raised p-1", className)}>
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={value === o.value} onClick={() => onChange(o.value)} className={cx("min-h-9 flex-1 rounded-lg px-3 text-sm whitespace-nowrap transition-colors pointer-coarse:min-h-10", value === o.value ? "bg-accent text-white" : "text-muted hover:text-ink")}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Tabs<T extends string>({ label, value, tabs, onChange }: { label: string; value: T; tabs: { value: T; label: ReactNode }[]; onChange: (v: T) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  // Keeps the chosen tab visible on narrow screens, also when the page opens on it. Moves only the strip, never the page.
  useEffect(() => {
    const strip = ref.current, tab = strip?.querySelector<HTMLElement>("[aria-selected=true]");
    if (strip && tab) strip.scrollTo({ left: tab.offsetLeft - strip.offsetLeft - (strip.clientWidth - tab.offsetWidth) / 2 });
  }, [value]);
  const move = (d: number) => {
    const i = (tabs.findIndex((t) => t.value === value) + d + tabs.length) % tabs.length;
    onChange(tabs[i].value);
    ref.current?.querySelectorAll<HTMLElement>("[role=tab]")[i]?.focus();
  };
  return (
    <div ref={ref} role="tablist" aria-label={label} onKeyDown={(e) => { if (e.key === "ArrowRight") move(1); if (e.key === "ArrowLeft") move(-1); }} className="no-bar flex gap-1 overflow-x-auto border-b border-line">
      {tabs.map((t) => (
        <button key={t.value} type="button" role="tab" aria-selected={value === t.value} tabIndex={value === t.value ? 0 : -1} onClick={() => onChange(t.value)} className={cx("relative min-h-11 px-3 text-sm whitespace-nowrap transition-colors", value === t.value ? "text-ink after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:rounded-full after:bg-accent" : "text-muted hover:text-ink")}>
          {t.label}
        </button>
      ))}
    </div>
  );
}

const tones = { neutral: "bg-raised text-muted", accent: "bg-accent-soft text-accent-ink", good: "bg-raised text-good", warn: "bg-warn-soft text-warn", bad: "bg-bad-soft text-bad" };
export function Badge({ tone = "neutral", children }: { tone?: keyof typeof tones; children: ReactNode }) {
  return <span className={cx("inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium whitespace-nowrap", tones[tone])}>{children}</span>;
}

export function ProgressBar({ value, label }: { value: number; label: string }) {
  const pct = Math.round(value * 100);
  return (
    <div role="progressbar" aria-label={label} aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} className="h-1.5 overflow-hidden rounded-full bg-line">
      <div className="h-full rounded-full bg-accent transition-[width] duration-500" style={{ width: `${Math.max(2, pct)}%` }} />
    </div>
  );
}

export function Notice({ tone = "info", title, children, action }: { tone?: "info" | "warn" | "bad" | "good"; title?: string; children?: ReactNode; action?: ReactNode }) {
  const Icon = { info: Info, warn: AlertTriangle, bad: CircleAlert, good: Check }[tone];
  const c = { info: "border-line bg-raised", warn: "border-warn/30 bg-warn-soft", bad: "border-bad/30 bg-bad-soft", good: "border-good/30 bg-raised" }[tone];
  return (
    <div role={tone === "bad" ? "alert" : "status"} className={cx("flex flex-wrap items-start gap-x-3 gap-y-3 rounded-xl border p-3.5 text-sm", c)}>
      <Icon aria-hidden className={cx("mt-0.5 size-4 shrink-0", { info: "text-accent-ink", warn: "text-warn", bad: "text-bad", good: "text-good" }[tone])} />
      <div className="min-w-0 flex-1 basis-48 leading-relaxed break-words">{title && <p className="font-medium">{title}</p>}{children && <div className={title ? "text-muted" : ""}>{children}</div>}</div>
      {action}
    </div>
  );
}

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center rounded-2xl border border-dashed border-line px-6 py-14 text-center">
      <p className="text-lg font-medium">{title}</p>
      {children && <p className="mt-1.5 max-w-md text-muted">{children}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}
export const Skeleton = ({ className }: { className?: string }) => <div aria-hidden className={cx("animate-pulse rounded-2xl bg-raised", className)} />;
export function LoadError({ error, retry }: { error: unknown; retry: () => void }) {
  return <Notice tone="bad" title="This couldn't be loaded" action={<Button size="sm" onClick={retry}>Try again</Button>}>{errorText(error)}</Notice>;
}

export function Modal({ open, onClose, title, description, children, wide }: { open: boolean; onClose: () => void; title: string; description?: ReactNode; children: ReactNode; wide?: boolean }) {
  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="animate-fade fixed inset-0 z-50 bg-black/65" />
        <Dialog.Content aria-describedby={description ? undefined : ""} className={cx("animate-rise fixed z-50 flex max-h-[92dvh] flex-col border border-line bg-panel max-sm:inset-x-0 max-sm:bottom-0 max-sm:rounded-t-3xl sm:top-1/2 sm:left-1/2 sm:w-[calc(100%-3rem)] sm:-translate-1/2 sm:rounded-2xl", wide ? "sm:max-w-2xl" : "sm:max-w-md")}>
          <div className="flex items-start justify-between gap-4 p-5 pb-3">
            <div><Dialog.Title className="text-lg font-semibold">{title}</Dialog.Title>{description && <Dialog.Description className="mt-1 text-sm text-muted">{description}</Dialog.Description>}</div>
            <Dialog.Close asChild><IconButton label="Close"><X className="size-5" /></IconButton></Dialog.Close>
          </div>
          <div className="overflow-y-auto px-5 pb-[max(1.25rem,env(safe-area-inset-bottom))]">{children}</div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

// --- toasts and confirmations ---------------------------------------------------------------------

type Toast = { id: number; tone: "good" | "bad"; text: string };
type Ask = { title: string; body: ReactNode; action: string; danger?: boolean; resolve: (ok: boolean) => void };
const Ctx = createContext<{ ok: (t: string) => void; fail: (e: unknown) => void; confirm: (a: Omit<Ask, "resolve">) => Promise<boolean> } | null>(null);
export const useFeedback = () => useContext(Ctx)!;

export function Feedback({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [ask, setAsk] = useState<Ask | null>(null);
  const seq = useRef(0);
  const push = useCallback((tone: Toast["tone"], text: string) => {
    const id = ++seq.current;
    setToasts((t) => [...t.filter((x) => x.text !== text).slice(-2), { id, tone, text }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), tone === "bad" ? 9000 : 4000);
  }, []);
  const value = useMemo(() => ({ ok: (t: string) => push("good", t), fail: (e: unknown) => push("bad", errorText(e)), confirm: (a: Omit<Ask, "resolve">) => new Promise<boolean>((resolve) => setAsk({ ...a, resolve })) }), [push]);
  const answer = (v: boolean) => { ask?.resolve(v); setAsk(null); };
  return (
    <Ctx.Provider value={value}>
      {children}
      <Modal open={!!ask} onClose={() => answer(false)} title={ask?.title ?? ""}>
        <div className="text-muted">{ask?.body}</div>
        <div className="mt-5 flex justify-end gap-2"><Button variant="ghost" onClick={() => answer(false)}>Cancel</Button><Button variant={ask?.danger ? "danger" : "primary"} onClick={() => answer(true)}>{ask?.action}</Button></div>
      </Modal>
      <div aria-live="polite" className="pointer-events-none fixed inset-x-0 top-0 z-[60] flex flex-col items-center gap-2 p-4 sm:items-end">
        {toasts.map((t) => (
          <div key={t.id} role={t.tone === "bad" ? "alert" : "status"} className="animate-rise pointer-events-auto flex w-full max-w-sm items-start gap-3 rounded-xl border border-line-strong bg-raised p-3.5 text-sm shadow-xl shadow-black/30">
            {t.tone === "good" ? <Check className="mt-0.5 size-4 shrink-0 text-good" aria-hidden /> : <CircleAlert className="mt-0.5 size-4 shrink-0 text-bad" aria-hidden />}
            <span className="min-w-0 flex-1 break-words">{t.text}</span>
            <button type="button" aria-label="Dismiss" onClick={() => setToasts((x) => x.filter((y) => y.id !== t.id))} className="text-muted hover:text-ink"><X className="size-4" /></button>
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}

export function PageHeader({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0"><h1 className="text-2xl font-semibold tracking-tight break-words sm:text-[28px]">{title}</h1>{children && <p className="mt-1 max-w-2xl text-muted">{children}</p>}</div>
      {action}
    </header>
  );
}
