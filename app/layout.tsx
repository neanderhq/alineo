import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "./globals.css";
import "@/components/motion/motion.css";
import "@/components/okr/shell.css";
import "@/components/shell/standard.css";
import type { ReactNode } from "react";

export const metadata = {
  title: "Neander Goals & OKRs · Strategic OKR Platform",
  icons: { icon: "/product-mark.svg" },
  description: "Connect strategic vision with everyday execution across your organization.",
};

const themeInitScript = `(function(){try{var stored=localStorage.getItem("okr-theme");var prefersDark=window.matchMedia("(prefers-color-scheme: dark)").matches;if(stored==="dark"||(!stored&&prefersDark))document.documentElement.classList.add("dark");}catch(e){}})();`;

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
