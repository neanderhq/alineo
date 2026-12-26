import type { ReactNode } from "react";
import Image from "next/image";
import "./auth.css";

/** One frame for every account screen outside the app. Pages supply content, never layout. */
export function AuthFrame({ title, description, options, children }: {
  title: string;
  description: ReactNode;
  options?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <main data-auth-page="">
      <div data-auth-column="">
        <div data-ui="auth-brand">
          <Image data-ui="brand-mark" className="rounded-full" src="/product-mark.svg" alt="" aria-hidden="true" width={44} height={44} priority />
          <span data-ui="brand-name">Neander Goals & OKRs</span>
        </div>
        <section data-auth-card="" aria-labelledby="auth-title">
          <header data-auth-heading="">
            <h1 id="auth-title" tabIndex={-1}>{title}</h1>
            <p>{description}</p>
          </header>
          {children}
          {options && <div data-auth-options="">{options}</div>}
        </section>
        <p data-auth-footer="">Goals, key results and check-ins in one place.</p>
      </div>
    </main>
  );
}
