import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Toni — audiobook studio",
  description: "Create audiobooks with local and remote text-to-speech models.",
};

const themeScript = `try { if(localStorage.getItem("toni-theme")==="paper") document.documentElement.dataset.theme="paper" } catch {}`;

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
