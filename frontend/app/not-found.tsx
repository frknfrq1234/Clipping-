import { LinkButton } from "@/components/ui";
export default function NotFound() {
  return <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center px-5"><h1 className="text-2xl font-semibold">This page doesn&apos;t exist</h1><p className="mt-2 text-muted">The link may be old, or the item was deleted.</p><LinkButton href="/" variant="primary" className="mt-6 self-start">Go to the dashboard</LinkButton></main>;
}
