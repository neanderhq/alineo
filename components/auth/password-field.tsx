"use client";

import { useState, type ComponentProps } from "react";
import { Eye, EyeOff } from "lucide-react";

/** Password input with a show/hide control. Starts hidden and keeps the typed value when it switches. */
export function PasswordField({ label = "Password", id = "password", children, ...input }: Omit<ComponentProps<"input">, "type"> & { label?: string }) {
  const [shown, setShown] = useState(false);
  const Icon = shown ? EyeOff : Eye;
  return (
    <div data-auth-field="">
      <label htmlFor={id}>{label}</label>
      <input id={id} name={id} required {...input} type={shown ? "text" : "password"} autoCapitalize="none" spellCheck={false} />
      <button type="button" data-auth-reveal="" aria-controls={id} aria-label={shown ? "Hide password" : "Show password"} onClick={() => setShown(!shown)}>
        <Icon aria-hidden="true" />
      </button>
      {children}
    </div>
  );
}
