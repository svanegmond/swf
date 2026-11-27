// Standing check: the server boots from this tree and serves the UI shell (curl -fsS equivalent).
import { check, drill, freePort, makeWorkspace, ServerProc } from "./support/workspace.ts";

await drill("boot check", async (cleanup) => {
  const workspace = makeWorkspace();
  const server = new ServerProc(workspace, await freePort(), {
    HOME: workspace.dir,
    SWF_CREDENTIALS_FILE: "",
    PI_CODING_AGENT_DIR: "",
    SWF_INFERENCE_API_KEY: "sk-boot-check-not-a-real-key",
    SWF_EGRESS_URL: "",
    SWF_EGRESS_KEY: "",
  });
  cleanup(() => server.stop());
  await server.start();
  const response = await fetch(server.url);
  const html = await response.text();
  check(response.ok && html.includes('<div id="root">'), "GET / returns the app shell");
  const healthResponse = await fetch(`${server.url}/api/health`);
  const health = (await healthResponse.json()) as { ok: boolean };
  check(healthResponse.status === 200 && health.ok === true, "GET /api/health returns 200 and ok");
});
