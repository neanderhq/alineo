import { isLoopbackFixture } from "./identity-provider";

/** Native SDK contract fixtures are available exclusively on disposable HTTP loopback app runs. */
export function fixtureAwsEndpoint() {
  const value = process.env.ALINEO_TEST_AWS_ENDPOINT;
  if (!value) return undefined;
  const endpoint = new URL(value);
  if (!isLoopbackFixture() || endpoint.protocol !== "http:" ||
      !["127.0.0.1", "localhost", "host.docker.internal"].includes(endpoint.hostname) ||
      endpoint.username || endpoint.password || endpoint.pathname !== "/" || endpoint.search || endpoint.hash) {
    throw new Error("AWS fixtures require an isolated loopback app and fixture endpoint.");
  }
  return endpoint.origin;
}
