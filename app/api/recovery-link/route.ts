import { sendPasswordReset } from "@/server/identity-provider";
import { isEmail, normalizeEmail } from "@/server/api-utils";
import { sameOrigin } from "@/server/request-origin";

export async function POST(request: Request) {
  if (!sameOrigin(request)) return Response.json({ error: "Request origin was not accepted." }, { status: 403 });
  const body = await request.json().catch(() => null);
  const email = typeof body?.email === "string" ? normalizeEmail(body.email) : "";
  if (!isEmail(email) || email.length > 254) return Response.json({ error: "Enter a valid account email." }, { status: 400 });
  try {
    await sendPasswordReset(email, request);
    return Response.json({ message: "If an account matches that email, you’ll receive a password reset email." });
  } catch {
    return Response.json({ error: "Account recovery is temporarily unavailable. Try again shortly." }, { status: 503 });
  }
}
