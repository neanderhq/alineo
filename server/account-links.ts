import { readFile } from "node:fs/promises";
import { Compute, ExternalAccountClient, IdTokenClient, Impersonated } from "google-auth-library";

const cloudScope = "https://www.googleapis.com/auth/cloud-platform";
const impersonation = /^https:\/\/iamcredentials\.googleapis\.com\/v1\/projects\/-\/serviceAccounts\/([a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com):generateAccessToken$/;
const transporterOptions = { timeout: 10_000, retryConfig: { retry: 0 } };
let transport: Promise<{ endpoint: URL; client: IdTokenClient }> | undefined;
let authorization: Promise<Headers> | undefined;

function workloadHeaders(client: IdTokenClient) {
  if (authorization) return authorization;
  const lookup = Promise.withResolvers<Headers>();
  authorization = lookup.promise;
  const deadline = setTimeout(() => lookup.reject(new Error("Workload identity timed out")), 12_000);
  deadline.unref();
  void client.getRequestHeaders().then(lookup.resolve, lookup.reject).finally(() => {
    clearTimeout(deadline);
    authorization = undefined;
  });
  return lookup.promise;
}

export function accountLinkEndpoint() {
  const endpoint = new URL(process.env.NEANDER_AUTH_ACCOUNT_LINK_URL ?? "");
  if (endpoint.protocol !== "https:" || endpoint.pathname !== "/cloud/auth/account-link" ||
      endpoint.username || endpoint.password || endpoint.search || endpoint.hash) throw new Error("Invalid account-link endpoint");
  return endpoint;
}

async function createTransport() {
  const endpoint = accountLinkEndpoint();

  let provider: Compute | Impersonated;
  if (process.env.K_SERVICE) {
    provider = new Compute();
  } else {
    // The Neander preview launcher supplies executable ADC for its own workload identity.
    const file = process.env.GOOGLE_APPLICATION_CREDENTIALS;
    if (!file) throw new Error("Preview workload identity is unavailable");
    const { service_account_impersonation_url, ...descriptor } = JSON.parse(await readFile(file, "utf8"));
    if (descriptor.type !== "external_account" || descriptor.token_url !== "https://sts.googleapis.com/v1/token" ||
        descriptor.subject_token_type !== "urn:ietf:params:oauth:token-type:jwt" ||
        !/^\/\/iam\.googleapis\.com\/projects\/\d+\/locations\/global\/workloadIdentityPools\/[\w-]+\/providers\/[\w-]+$/.test(descriptor.audience) ||
        typeof descriptor.credential_source?.executable?.command !== "string") throw new Error("Invalid preview credential");
    const account = impersonation.exec(service_account_impersonation_url)?.[1];
    const federated = ExternalAccountClient.fromJSON({ ...descriptor, scopes: [cloudScope], transporterOptions });
    if (!account || !federated) throw new Error("Preview workload identity is unavailable");
    provider = new Impersonated({ sourceClient: federated, targetPrincipal: account, targetScopes: [cloudScope], delegates: [], transporterOptions });
  }
  return { endpoint, client: new IdTokenClient({ targetAudience: endpoint.href, idTokenProvider: provider }) };
}

export async function managedPasswordResetCode(email: string) {
  try {
    transport ??= createTransport().catch(error => { transport = undefined; throw error; });
    const { endpoint, client } = await transport;
    const bearer = (await workloadHeaders(client)).get("authorization");
    if (!bearer) throw new Error("Workload identity is unavailable");
    const response = await fetch(endpoint, {
      method: "POST", headers: { authorization: bearer, "content-type": "application/json" },
      body: JSON.stringify({ purpose: "reset", email }), redirect: "error", cache: "no-store", signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error("Account link unavailable");
    const outcome = await response.json();
    if (outcome?.status === "no_action") return null;
    if (outcome?.status === "issued" && typeof outcome.code === "string" && /^[!-~]{1,256}$/.test(outcome.code)) return outcome.code;
    throw new Error("Invalid account link response");
  } catch {
    // Transport and provider errors can contain account details or bearer credentials.
    throw new Error("Managed account link generation is unavailable.");
  }
}
