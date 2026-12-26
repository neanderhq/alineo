import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getSession, sessionCookie } from "@/server/auth";
import { getRequestContext } from "@/server/request-context";
import { AuthScreen } from "./auth-screen";

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ reset?: string; session?: string }>;
}) {
  const { reset, session } = await searchParams;
  const requestHeaders = await headers();
  // After a reset, ask for the new password even if another account is still signed in here.
  if (reset !== "success" && sessionCookie(requestHeaders)) {
    const context = await getRequestContext().catch(() => null);
    if (context) redirect(context.isActive ? "/dashboard" : "/deactivated");
    if (await getSession(requestHeaders).catch(() => null)) redirect("/onboarding");
  }

  const initialNotice =
    reset === "success"
      ? "Password updated. Sign in with your new password."
      : session === "expired"
        ? "Your session ended. Sign in again to continue."
        : null;

  return <AuthScreen initialNotice={initialNotice} />;
}
