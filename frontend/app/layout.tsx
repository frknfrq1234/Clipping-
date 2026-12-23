import type { Metadata, Viewport } from "next";
import { Feedback } from "@/components/ui";
import "./globals.css";

export const metadata: Metadata = { title: { default: "ViralClip AI Studio", template: "%s · ViralClip" }, description: "Turn long videos into captioned vertical clips.", robots: { index: false } };
export const viewport: Viewport = { width: "device-width", initialScale: 1, viewportFit: "cover", themeColor: "#0b0a0e" };

const theme = `try{document.documentElement.dataset.theme=localStorage.getItem("vc-theme")==="light"?"light":"dark"}catch(e){}`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" data-theme="dark" suppressHydrationWarning>
      <head><script dangerouslySetInnerHTML={{ __html: theme }} /></head>
      <body><Feedback>{children}</Feedback></body>
    </html>
  );
}
