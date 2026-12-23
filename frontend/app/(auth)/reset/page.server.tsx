"use client";
import { useState } from "react";
import { AuthForm, Password } from "@/components/auth-form";
import { LinkButton, Notice } from "@/components/ui";
import { api } from "@/lib/api";

export default function Reset() {
  const [password, setPassword] = useState("");
  const [done, setDone] = useState(false);
  if (done) return <div className="space-y-4"><Notice tone="good" title="Your password was changed">You were signed out on every device.</Notice><LinkButton href="/login" variant="primary">Sign in</LinkButton></div>;
  return (
    <AuthForm title="Choose a new password" action="Save password" submit={async () => { await api("/auth/reset", { json: { token: location.hash.slice(1), password } }); setDone(true); }}>
      <Password value={password} onChange={setPassword} autoComplete="new-password" hint="At least 10 characters." />
    </AuthForm>
  );
}
