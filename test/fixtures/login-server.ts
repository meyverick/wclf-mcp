/**
 * Test fixture entrypoint for the subprocess-exit test: same wiring as
 * src/main.ts, but with an injected ephemeral port and a fake browser opener
 * so the test never binds port 8765 or opens a real browser.
 */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { FOREVER_HOST } from "../../src/config.ts";
import { LoginManager } from "../../src/login.ts";
import { createServer } from "../../src/server.ts";
import { Upstream } from "../../src/upstream.ts";

const config = {
  clientId: "fixture-client-id",
  clientSecret: "fixture-client-secret",
  userToken: undefined,
  baseUrl: FOREVER_HOST,
  oauthUrl: `${FOREVER_HOST}/oauth/token`,
};

const upstream = new Upstream({ config, log: () => {} });
const loginManager = new LoginManager({
  config,
  onToken: upstream,
  port: 0,
  sleep: () => new Promise<void>(() => {}),
  openBrowser: (url) => {
    console.error(`fixture-opener-called ${new URL(url).pathname}`);
  },
});

const server = createServer(upstream, loginManager);
await server.connect(new StdioServerTransport());
