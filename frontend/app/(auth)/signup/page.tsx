"use client";
import Link from "next/link";
import { useState } from "react";
import useSWR from "swr";
import { AuthForm, Password, nextPath } from "@/components/auth-form";
import { Field, LinkButton, Notice } from "@/components/ui";
import { api, fetcher } from "@/lib/api";
import type { Status } from "@/lib/types";

export default function Signup() {
  const { data } = useSWR<Status>("/status", fetcher);
  const [f, set] = useState({ name: "", email: "", password: "" });
  if (data && !data.registration_enabled) return <div className="space-y-4"><Notice title="New sign-ups are turned off">Ask the administrator of this server for an account.</Notice><LinkButton href="/login">Go to sign in</LinkButton></div>;
  return (
    <AuthForm title="Create your account" action="Create account" intro={data?.first_run ? "You're the first person here, so this account will be the administrator." : undefined} submit={async () => { await api("/auth/register", { json: f }); location.assign(nextPath()); }} footer={<>Already have an account? <Link href="/login" className="text-accent-ink hover:underline">Sign in</Link></>}>
      <Field label="Name">{(id) => <input id={id} className="field" autoComplete="name" maxLength={120} value={f.name} onChange={(e) => set({ ...f, name: e.target.value })} autoFocus />}</Field>
      <Field label="Email">{(id) => <input id={id} className="field" type="email" autoComplete="email" value={f.email} onChange={(e) => set({ ...f, email: e.target.value })} required />}</Field>
      <Password value={f.password} onChange={(password) => set({ ...f, password })} autoComplete="new-password" hint="At least 10 characters." />
    </AuthForm>
  );
}
