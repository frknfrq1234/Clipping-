"use client";
import Link from "next/link";
import { useState } from "react";
import useSWR from "swr";
import { AuthForm, Password, nextPath } from "@/components/auth-form";
import { Field } from "@/components/ui";
import { api, fetcher } from "@/lib/api";
import type { Status } from "@/lib/types";

export default function Login() {
  const { data } = useSWR<Status>("/status", fetcher);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  return (
    <AuthForm title="Sign in" action="Sign in" submit={async () => { await api("/auth/login", { json: { email, password } }); location.assign(nextPath()); }}
      footer={<span className="flex flex-wrap justify-between gap-2"><Link href="/forgot" className="text-accent-ink hover:underline">Forgot your password?</Link>{data?.registration_enabled && <Link href="/signup" className="text-accent-ink hover:underline">Create an account</Link>}</span>}>
      <Field label="Email">{(id) => <input id={id} className="field" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />}</Field>
      <Password value={password} onChange={setPassword} autoComplete="current-password" />
    </AuthForm>
  );
}
