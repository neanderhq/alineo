import { redirect } from "next/navigation";
import { AuthFrame } from "@/components/auth/auth-frame";
import { getRequestContext } from "@/server/request-context";
import { SignOutButton } from "./sign-out-button";

export const dynamic = "force-dynamic";

export default async function DeactivatedPage() {
  const context = await getRequestContext().catch(() => null);
  if (!context) redirect("/");
  if (context.isActive) redirect("/dashboard");

  return (
    <AuthFrame
      title="Your access is paused"
      description={`Your account in ${context.companyName} has been deactivated by an admin, so you can no longer open this workspace.`}
    >
      <p className="text-sm">
        Your past check-ins and comments are kept. If you think this is a mistake, contact a workspace admin to reactivate your account.
      </p>
      <SignOutButton />
    </AuthFrame>
  );
}
