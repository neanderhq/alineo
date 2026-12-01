import { escapeHtml, sendEmail } from "./email";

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
  const result = await sendEmail({
    to,
    subject: `${inviterName} invited you to ${companyName} on Alineo`,
    text: `${inviterName} invited you to join ${companyName} on Alineo. Accept the invitation here (valid for 7 days): ${url}`,
    html: `<p>${escapeHtml(inviterName)} invited you to join <strong>${escapeHtml(companyName)}</strong> on Alineo.</p><p><a href="${escapeHtml(url)}">Accept invitation</a></p><p>This link is valid for 7 days.</p>`,
  });
  return result.status === "failed" ? { status: "failed", error: result.error } : { status: result.status, error: null };
}
