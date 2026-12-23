"use client";
import { Button } from "@/components/ui";
export default function Error({ reset }: { reset: () => void }) {
  return <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center px-5"><h1 className="text-2xl font-semibold">This page stopped working</h1><p className="mt-2 text-muted">Your work on the server is safe. Reload the page to carry on.</p><Button variant="primary" onClick={reset} className="mt-6 self-start">Reload</Button></main>;
}
