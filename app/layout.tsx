import "./globals.css";
import type { ReactNode } from "react";

export const metadata = {
  title: "Alineo · Strategic OKR Platform",
  icons: { icon: "/alineo-logo.png" },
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
