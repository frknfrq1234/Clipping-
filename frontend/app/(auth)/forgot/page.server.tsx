"use client";
import Link from "next/link";
import { useState } from "react";
import useSWR from "swr";
import { AuthForm } from "@/components/auth-form";
import { Field, LinkButton, Notice } from "@/components/ui";
import { api, fetcher } from "@/lib/api";
import type { Status } from "@/lib/types";

export default function Forgot() {
  const { data } = useSWR<Status>("/status", fetcher);
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState("");
  if (data && !data.email_enabled) return <div className="space-y-4"><Notice title="This server can't send email">Ask your administrator for a reset link. They can create one under Admin → Users.</Notice><LinkButton href="/login">Go to sign in</LinkButton></div>;
  if (sent) return <div className="space-y-4"><Notice title="Check your inbox">{sent}</Notice><LinkButton href="/login">Go to sign in</LinkButton></div>;
  return (
    <AuthForm title="Reset your password" intro="We'll email you a link to choose a new one." action="Send the link" submit={async () => setSent((await api<{ message: string }>("/auth/forgot", { json: { email } })).message)} footer={<Link href="/login" className="text-accent-ink hover:underline">Go to sign in</Link>}>
      <Field label="Email">{(id) => <input id={id} className="field" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />}</Field>
    </AuthForm>
  );
}
