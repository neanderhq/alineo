import { sendEmail } from "./email";
import { renderEmail } from "./email-template";

export type DeliveryResult =
  | { status: "sent"; error: null }
  | { status: "in_app_only"; error: null }
  | { status: "failed"; error: string };

/**
 * Sends the native invitation email. Admins may also copy the link from the app.
 */
export async function sendInvitationEmail({ to, url, companyName, inviterName }: {
  to: string;
  url: string;
  companyName: string;
  inviterName: string;
}): Promise<DeliveryResult> {
  const body = `${inviterName} invited you to join ${companyName} on Neander Goals & OKRs.`;
  const result = await sendEmail({
    to,
    subject: `${inviterName} invited you to ${companyName} on Neander Goals & OKRs`,
    text: `${body} Accept the invitation here (valid for 7 days): ${url}`,
    html: renderEmail({
      title: `Join ${companyName}`,
      preview: "Accept your Neander Goals & OKRs invitation within 7 days.",
      body,
      action: { label: "Accept invitation", url },
      note: "This link is valid for 7 days.",
    }),
  });
  return result.status === "failed" ? { status: "failed", error: result.error } : { status: result.status, error: null };
}
