import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "./globals.css";
import "@/components/motion/motion.css";
import "@/components/okr/shell.css";
import "@/components/shell/standard.css";
import type { ReactNode } from "react";
import { themeKey, themeScript } from "@/components/shell/theme";

export const metadata = {
  title: "Neander Goals & OKRs · Strategic OKR Platform",
  icons: { icon: "/product-mark.svg" },
  description: "Connect strategic vision with everyday execution across your organization.",
};

// The choice this app saved before it used the shared key. It moves over once.
const carryOver = `try{var old=localStorage.getItem("okr-theme");if(old){if(!localStorage.getItem("${themeKey}"))localStorage.setItem("${themeKey}",old);localStorage.removeItem("okr-theme")}}catch(e){}`;

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: `${carryOver};${themeScript}` }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
