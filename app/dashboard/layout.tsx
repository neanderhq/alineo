import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getRequestContext } from "@/server/request-context";
import { getSession, sessionCookie } from "@/server/auth";
import { DashboardShell } from "@/components/okr/dashboard-shell";

export const dynamic = "force-dynamic";

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const requestHeaders = await headers();
  if (!sessionCookie(requestHeaders)) redirect("/");

  const context = await getRequestContext().catch(() => null);
  if (!context) {
    const session = await getSession(requestHeaders).catch(() => null);
    if (session) redirect("/onboarding");
    redirect("/?session=expired");
  }
  if (!context.isActive) redirect("/deactivated");

  return <DashboardShell>{children}</DashboardShell>;
}
