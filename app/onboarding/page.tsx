import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getSession } from "@/server/auth";
import { getRequestContext } from "@/server/request-context";
import { WorkspaceSetup } from "./workspace-setup";

export const dynamic = "force-dynamic";

export default async function OnboardingPage() {
  const session = await getSession(await headers()).catch(() => null);
  if (!session) redirect("/");
  const context = await getRequestContext();
  if (context) redirect(context.isActive ? "/dashboard" : "/deactivated");
  return <WorkspaceSetup />;
}
