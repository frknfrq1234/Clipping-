"use client";
import { Eye, EyeOff } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";
import { errorText } from "@/lib/api";
import { Button, Field, IconButton, Notice } from "./ui";

export function Password({ value, onChange, label = "Password", hint, autoComplete }: { value: string; onChange: (v: string) => void; label?: string; hint?: string; autoComplete: "current-password" | "new-password" }) {
  const [show, setShow] = useState(false);
  return (
    <Field label={label} hint={hint}>
      {(id) => <div className="relative"><input id={id} className="field pr-12" type={show ? "text" : "password"} value={value} onChange={(e) => onChange(e.target.value)} autoComplete={autoComplete} minLength={autoComplete === "new-password" ? 10 : undefined} required /><IconButton label={show ? "Hide password" : "Show password"} onClick={() => setShow(!show)} className="absolute top-1/2 right-1 -translate-y-1/2">{show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}</IconButton></div>}
    </Field>
  );
}

export function AuthForm({ title, intro, action, submit, children, footer }: { title: string; intro?: ReactNode; action: string; submit: () => Promise<void>; children: ReactNode; footer?: ReactNode }) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const go = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try { await submit(); } catch (x) { setError(errorText(x)); setBusy(false); }
  };
  return (
    <form onSubmit={go} className="animate-rise space-y-4">
      <div><h1 className="text-2xl font-semibold tracking-tight">{title}</h1>{intro && <p className="mt-1.5 text-muted">{intro}</p>}</div>
      {error && <Notice tone="bad">{error}</Notice>}
      {children}
      <Button type="submit" variant="primary" busy={busy} className="w-full">{action}</Button>
      {footer && <p className="text-sm text-muted">{footer}</p>}
    </form>
  );
}
export const nextPath = () => {
  const n = new URLSearchParams(location.search).get("next") ?? "/";
  return /^\/(?![/\\])/.test(n) ? n : "/"; // same-site paths only
};
