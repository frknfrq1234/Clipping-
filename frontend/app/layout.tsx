import type { Metadata, Viewport } from "next";
import { Feedback } from "@/components/ui";
import { BASE, BROWSER } from "@/lib/edition";
import "./globals.css";

export const metadata: Metadata = { title: { default: "ViralClip AI Studio", template: "%s · ViralClip" }, description: "Turn long videos into captioned vertical clips.", robots: { index: BROWSER } };
export const viewport: Viewport = { width: "device-width", initialScale: 1, viewportFit: "cover", themeColor: "#0b0a0e" };

const theme = `try{document.documentElement.dataset.theme=localStorage.getItem("vc-theme")==="light"?"light":"dark"}catch(e){}`;

// GitHub Pages can't send the two headers that let a page use several processor cores. A small service worker adds
// them, which takes one reload on the first visit.
const isolate = `if(!self.crossOriginIsolated&&self.isSecureContext&&navigator.serviceWorker&&self===top){navigator.serviceWorker.addEventListener("controllerchange",function(){try{if(sessionStorage.getItem("vc-iso"))return;sessionStorage.setItem("vc-iso","1");location.reload()}catch(e){}});navigator.serviceWorker.register("${BASE}/sw.js").catch(function(){})}`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" data-theme="dark" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: BROWSER ? theme + isolate : theme }} />
        {/* Written by browser/prepare.mjs: the site can be added to a phone's home screen and then opens without browser chrome. */}
        {BROWSER && <>
          <link rel="manifest" href={`${BASE}/manifest.webmanifest`} />
          <link rel="apple-touch-icon" href={`${BASE}/apple-touch-icon.png`} />
          <meta name="mobile-web-app-capable" content="yes" />
          <meta name="apple-mobile-web-app-capable" content="yes" />
          <meta name="apple-mobile-web-app-title" content="ViralClip" />
          <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
        </>}
      </head>
      <body><Feedback>{children}</Feedback></body>
    </html>
  );
}
