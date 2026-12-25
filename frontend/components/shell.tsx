"use client";
import { Activity, Clapperboard, Film, Home, LogOut, Menu, Moon, Music2, Plus, Send, Settings, ShieldCheck, Sun, WandSparkles, WifiOff, X } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import useSWR, { useSWRConfig } from "swr";
import { ApiError, api, fetcher } from "@/lib/api";
import { BROWSER } from "@/lib/edition";
import type { Status, User } from "@/lib/types";
import { Logo } from "./bits";
import { Button, IconButton, LinkButton, Skeleton, cx, useFeedback } from "./ui";

const nav = [
  { href: "/", label: "Dashboard", icon: Home }, { href: "/generate", label: "AI Generator", icon: WandSparkles }, { href: "/projects", label: "Videos", icon: Film }, { href: "/clips", label: "Clips", icon: Clapperboard },
  { href: "/posts", label: "Posts", icon: Send }, { href: "/music", label: "Music", icon: Music2 }, { href: "/jobs", label: "Activity", icon: Activity }, { href: "/settings", label: "Settings", icon: Settings },
].filter((n) => !BROWSER || n.href !== "/posts");
export const useMe = () => useSWR<User>("/auth/me", fetcher, { shouldRetryOnError: false, revalidateOnFocus: false });

const subscribeTheme = (cb: () => void) => { window.addEventListener("vc-theme", cb); return () => window.removeEventListener("vc-theme", cb); };
export function ThemeToggle({ withLabel }: { withLabel?: boolean }) {
  const theme = useSyncExternalStore(subscribeTheme, () => document.documentElement.dataset.theme ?? "dark", () => "dark");
  const flip = () => {
    const next = theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem("vc-theme", next); } catch { /* private mode: the choice lasts until reload */ }
    window.dispatchEvent(new Event("vc-theme"));
  };
  const Icon = theme === "dark" ? Sun : Moon;
  const label = theme === "dark" ? "Use light theme" : "Use dark theme";
  return withLabel ? <button type="button" onClick={flip} className="flex min-h-11 w-full items-center gap-3 rounded-xl px-3 text-[15px] text-muted transition-colors hover:bg-raised hover:text-ink"><Icon className="size-[18px]" aria-hidden />{label}</button> : <IconButton label={label} onClick={flip}><Icon className="size-5" /></IconButton>;
}

function NavLinks({ admin, onPick }: { admin: boolean; onPick?: () => void }) {
  const path = usePathname();
  const items = admin ? [...nav, { href: "/admin", label: "Admin", icon: ShieldCheck }] : nav;
  return (
    <ul className="space-y-0.5">
      {items.map(({ href, label, icon: Icon }) => {
        const on = href === "/" ? path === "/" : path.startsWith(href);
        return (
          <li key={href}>
            <Link href={href} onClick={onPick} aria-current={on ? "page" : undefined} className={cx("flex min-h-11 items-center gap-3 rounded-xl px-3 text-[15px] transition-colors", on ? "bg-accent-soft font-medium text-accent-ink" : "text-muted hover:bg-raised hover:text-ink")}>
              <Icon className="size-[18px]" aria-hidden />{label}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

function Account({ me }: { me: User }) {
  const { fail } = useFeedback();
  const { mutate } = useSWRConfig();
  const router = useRouter();
  const signOut = async () => {
    try {
      await api("/auth/logout", { method: "POST" });
      await mutate(() => true, undefined, { revalidate: false });
      router.replace("/login");
    } catch (e) { fail(e); }
  };
  return (
    <div className="border-t border-line pt-3">
      <ThemeToggle withLabel />
      {!BROWSER && <><button type="button" onClick={signOut} className="flex min-h-11 w-full items-center gap-3 rounded-xl px-3 text-[15px] text-muted transition-colors hover:bg-raised hover:text-ink"><LogOut className="size-[18px]" aria-hidden />Sign out</button>
      <p className="truncate px-3 pt-2 text-sm text-faint" title={me.email}>{me.email}</p></>}
    </div>
  );
}

/** Shown instead of the app when there is no backend to talk to: says exactly what is missing. */
export function BackendMissing({ retry }: { retry: () => void }) {
  const configured = !!process.env.BACKEND_CONFIGURED;
  return (
    <main className="mx-auto flex min-h-dvh max-w-lg flex-col justify-center px-5 py-12">
      <Logo className="mb-6 size-11" />
      <h1 className="text-2xl font-semibold tracking-tight">{configured ? "The processing server isn't responding" : "This site has no processing server yet"}</h1>
      <p className="mt-3 leading-relaxed text-muted">
        {configured ? "The web app is running, but the ViralClip API behind it didn't answer. It may be starting up, stopped, or set to a wrong address." : "The web app is deployed, but uploading, transcribing and rendering need the ViralClip API and a worker, which run on a separate server."}
      </p>
      <ol className="mt-6 list-decimal space-y-2 pl-5 text-[15px] leading-relaxed text-muted marker:text-faint">
        <li>Start the API and the worker. <code className="text-ink">docker compose up -d</code> runs both.</li>
        <li>Set <code className="text-ink">BACKEND_URL</code> to the address of the API and rebuild this web app.</li>
        <li>Open <code className="text-ink">/api/health</code> on this site. It should say <code className="text-ink">ok</code>.</li>
      </ol>
      <div className="mt-7 flex gap-2"><Button variant="primary" onClick={retry}>Check again</Button><LinkButton href="https://github.com/frknfrq1234/Clipping-/blob/main/docs/DEPLOYMENT.md">Deployment guide</LinkButton></div>
    </main>
  );
}

const online = (cb: () => void) => { window.addEventListener("online", cb); window.addEventListener("offline", cb); return () => { window.removeEventListener("online", cb); window.removeEventListener("offline", cb); }; };

/** Browser edition: says up front when this browser lacks what video work needs. */
const never = () => () => undefined;
function Limits() {
  const able = useSyncExternalStore(never, () => "VideoEncoder" in window && "VideoDecoder" in window && "OffscreenCanvas" in window, () => true);
  return able ? null : <div role="alert" className="bg-warn-soft px-4 py-2 text-center text-sm text-warn">This browser can&apos;t edit video. Open this page in an up-to-date Chrome, Edge or Safari.</div>;
}

export function Shell({ children }: { children: ReactNode }) {
  const { data: me, error, mutate } = useMe();
  const { data: status } = useSWR<Status>(me ? "/status" : null, fetcher, { refreshInterval: 30000 });
  const isOnline = useSyncExternalStore(online, () => navigator.onLine, () => true);
  const path = usePathname();
  const [menuAt, setMenuAt] = useState<string | null>(null);
  const menu = menuAt === path; // changing page closes the menu
  useEffect(() => {
    if (!menu) return;
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setMenuAt(null);
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [menu]);
  if (error && !(error instanceof ApiError && error.status === 401)) {
    if (error instanceof ApiError && ["backend_unavailable", "offline"].includes(error.code)) return <BackendMissing retry={() => mutate()} />;
    if (BROWSER) return <main className="mx-auto max-w-lg px-5 py-24"><h1 className="text-2xl font-semibold">ViralClip can&apos;t start in this browser</h1><p className="mt-3 mb-6 text-muted">{error.message}</p><Button variant="primary" onClick={() => mutate()}>Try again</Button></main>;
    return <main className="mx-auto max-w-lg px-5 py-24"><h1 className="text-2xl font-semibold">You can&apos;t open this account</h1><p className="mt-3 text-muted">{error.message}</p><LinkButton href="/login" className="mt-6">Go to sign in</LinkButton></main>;
  }
  if (!me) return <div className="mx-auto max-w-6xl space-y-4 p-6" aria-busy="true" aria-label="Loading"><Skeleton className="h-10 w-48" /><Skeleton className="h-28" /><Skeleton className="h-64" /></div>;
  const tab = (href: string, label: string, Icon: typeof Home) => {
    const on = href === "/" ? path === "/" : path.startsWith(href);
    return <Link href={href} aria-current={on ? "page" : undefined} className={cx("flex flex-col items-center justify-center gap-0.5 text-[11px]", on ? "text-accent-ink" : "text-muted")}><Icon className="size-[22px]" aria-hidden />{label}</Link>;
  };
  const editor = /^\/clips\/[^/]+/.test(path);
  return (
    <div className="lg:pl-60">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-lg focus:bg-accent focus:px-4 focus:py-2 focus:text-white">Skip to content</a>
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-60 flex-col border-r border-line bg-panel p-4 lg:flex">
        <Link href="/" className="mb-6 flex items-center gap-2.5 px-1.5 font-semibold tracking-tight"><Logo />ViralClip</Link>
        <LinkButton href="/new" variant="primary" className="mb-4"><Plus className="size-4" aria-hidden />New video</LinkButton>
        <nav aria-label="Main" className="flex-1 overflow-y-auto"><NavLinks admin={me.role === "admin"} /></nav>
        <Account me={me} />
      </aside>
      <header className={cx("sticky top-0 z-30 flex h-14 items-center justify-between border-b border-line bg-bg px-4 lg:hidden", editor && "max-lg:hidden")}>
        <Link href="/" className="flex items-center gap-2 font-semibold tracking-tight"><Logo className="size-7" />ViralClip</Link>
        <IconButton label={menu ? "Close menu" : "Open menu"} aria-expanded={menu} onClick={() => setMenuAt(menu ? null : path)}>{menu ? <X className="size-5" /> : <Menu className="size-5" />}</IconButton>
      </header>
      {menu && <div className="animate-fade fixed inset-x-0 top-14 bottom-0 z-40 overflow-y-auto bg-bg p-4 lg:hidden"><nav aria-label="Main"><NavLinks admin={me.role === "admin"} onPick={() => setMenuAt(null)} /></nav><div className="mt-4"><Account me={me} /></div></div>}
      {!isOnline && !BROWSER && <div role="alert" className="flex items-center justify-center gap-2 bg-warn-soft px-4 py-2 text-sm text-warn"><WifiOff className="size-4" aria-hidden />You&apos;re offline. Changes will fail until the connection is back.</div>}
      {BROWSER && <Limits />}
      {isOnline && status && status.workers_online === 0 && <div role="status" className="bg-warn-soft px-4 py-2 text-center text-sm text-warn">No processing worker is running, so videos and exports will wait in the queue{me.role === "admin" ? <>. <Link href="/admin?tab=health" className="underline">See system health</Link></> : " until the administrator starts one."}</div>}
      <main id="main" className={cx("mx-auto max-w-6xl px-4 pt-6 pb-28 sm:px-6 lg:px-8 lg:pt-9 lg:pb-12", editor && "max-lg:p-0 max-lg:pb-0")}>{children}</main>
      {!editor && (
        <nav aria-label="Quick" className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-line bg-panel pb-[env(safe-area-inset-bottom)] lg:hidden [&>*]:h-16">
          {tab("/", "Home", Home)}
          {tab("/projects", "Videos", Film)}
          <Link href="/new" aria-label="New video" className="grid place-items-center"><span className="grid size-12 place-items-center rounded-2xl bg-accent text-white"><Plus className="size-6" /></span></Link>
          {tab("/clips", "Clips", Clapperboard)}
          {BROWSER ? tab("/settings", "Settings", Settings) : tab("/posts", "Posts", Send)}
        </nav>
      )}
    </div>
  );
}
