import { releaseGuards } from "./leave-guard.ts";

/** Long enough for a slow connection. After this the person gets their form back. */
const ANSWER_LIMIT_MS = 20_000;
/** For import previews: nothing is saved, but the limit includes uploading the file. */
export const PREVIEW_LIMIT_MS = 60_000;
/** For imports and anything else that sends many emails, one after another. */
export const LONG_LIMIT_MS = 15 * 60_000;

/** The server may have saved it, so this never says "not saved". */
export const UNCONFIRMED = "We could not confirm this was saved because the server did not answer. What you entered is still here. Check whether it went through before trying again.";

export interface ApiResult {
  ok: boolean;
  /** 0 when no answer arrived. */
  status: number;
  data: Record<string, unknown> & { error?: string };
}

/** Sends a request and always settles: a dropped connection or a missing answer comes back as status 0. */
export async function requestJson(url: string, method: string, body?: unknown, limit = ANSWER_LIMIT_MS): Promise<ApiResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), limit);
  try {
    const response = await fetch(url, {
      method,
      cache: "no-store",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    const data = await response.json().catch(() => {
      if (controller.signal.aborted) throw new Error("No answer");
      return {};
    });
    return { ok: response.ok, status: response.status, data: data ?? {} };
  } catch {
    return { ok: false, status: 0, data: { error: "The server did not answer. Check your connection and try again." } };
  } finally {
    clearTimeout(timer);
  }
}

/** For signed-in pages: an ended session goes to sign-in, and an unanswered save says it is unconfirmed. */
export async function apiRequest(url: string, method: string, body?: unknown, limit?: number): Promise<ApiResult> {
  const result = await requestJson(url, method, body, limit);
  if (result.status === 401) {
    releaseGuards();
    window.location.href = "/?session=expired";
  }
  return result.status === 0 && method !== "GET" ? { ...result, data: { error: UNCONFIRMED } } : result;
}

/** What to say after a save, when the refresh that follows may have failed. */
export function savedMessage(message: string, refreshed: boolean) {
  return refreshed ? message : `${message} We could not refresh this page, so it may show older details. Reload it to see the latest.`;
}

export const errorTitle = (error: string, refused: string) => error === UNCONFIRMED ? "Not confirmed" : refused;
