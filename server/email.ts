import { SESv2Client, SendEmailCommand } from "@aws-sdk/client-sesv2";
import { fixtureAwsEndpoint } from "./provider-fixture";

export type EmailResult =
  | { status: "sent"; error?: undefined }
  | { status: "in_app_only"; error?: undefined }
  | { status: "failed"; error: string };

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

export function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
}

export function hasManagedEmail() {
  return Boolean(process.env.AWS_REGION && process.env.AWS_SES_CONFIGURATION_SET && process.env.NEANDER_EMAIL_FROM);
}

export async function sendEmail(message: EmailMessage): Promise<EmailResult> {
  if (!hasManagedEmail()) return { status: "in_app_only" };
  let client: SESv2Client | undefined;
  try {
    client = new SESv2Client({ region: process.env.AWS_REGION, endpoint: fixtureAwsEndpoint(), maxAttempts: 1 });
    const result = await client.send(new SendEmailCommand({
      FromEmailAddress: process.env.NEANDER_EMAIL_FROM,
      ConfigurationSetName: process.env.AWS_SES_CONFIGURATION_SET,
      Destination: { ToAddresses: [message.to] },
      Content: { Simple: {
        Subject: { Data: message.subject, Charset: "UTF-8" },
        Body: {
          Text: { Data: message.text, Charset: "UTF-8" },
          Html: { Data: message.html ?? `<p>${escapeHtml(message.text).replaceAll("\n", "<br>")}</p>`, Charset: "UTF-8" },
        },
      } },
    }), { abortSignal: AbortSignal.timeout(10_000) });
    return result.MessageId ? { status: "sent" } : { status: "failed", error: "The email service returned no delivery receipt." };
  } catch {
    return { status: "failed", error: "The managed email service could not accept this message. Try again." };
  } finally {
    client?.destroy();
  }
}
