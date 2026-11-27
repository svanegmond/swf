// browser_open starts Chromium inside the side container. The factory brings that
// container up when needed; Chromium still never runs in the factory process.
// Each call is a new browser.
import { dirname } from "node:path";
import { ensureUp, composeFile, projectName, run, childEnv, failureText, SERVICE } from "./_container.mjs";

export function parseHttpUrl(raw) {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 2000) throw new Error("URL must be http or https");
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("URL must be http or https");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("URL must be http or https");
  if (url.username !== "" || url.password !== "") throw new Error("URL must not include a username or password");
  return url.href;
}

export function formatSnapshot(url, html) {
  const raw = String(html ?? "");
  const title = (/<title[^>]*>([^<]*)<\/title>/i.exec(raw)?.[1] ?? "").replace(/\s+/g, " ").trim();
  const body = raw
    .replace(/<title[^>]*>[^<]*<\/title>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 4000);
  if (title === "" && body === "") throw new Error("The page snapshot was empty");
  return `url: ${url}\ntitle: ${title}\n${body}`;
}

export { composeFile, projectName, failureText };

export async function openPage(env, workspace, rawUrl) {
  const url = parseHttpUrl(rawUrl);
  const file = composeFile(env);
  const project = projectName(env);
  const envForDocker = childEnv(env, workspace, project);
  let stdout;
  try {
    await ensureUp(env, workspace, file, project);
    ({ stdout } = await run(
      [
        "compose", "-f", file, "-p", project, "exec", "-T",
        "-e", "HOME=/tmp",
        "-e", "XDG_CACHE_HOME=/tmp",
        "-e", "XDG_CONFIG_HOME=/tmp",
        SERVICE,
        "chromium",
        "--headless",
        "--disable-gpu",
        "--no-sandbox",
        "--disable-dev-shm-usage",
        "--no-first-run",
        "--user-data-dir=/tmp/swf-chrome",
        "--disk-cache-dir=/tmp/swf-chrome-cache",
        "--virtual-time-budget=8000",
        "--dump-dom",
        url,
      ],
      envForDocker,
      dirname(file),
    ));
  } catch (error) {
    throw new Error(failureText(error));
  }
  return formatSnapshot(url, stdout);
}

export default (sdk) => {
  sdk.host.operation({
    name: "browser_open",
    description:
      "Open an http or https URL in Chromium inside the side container and return a text snapshot. Starts the container if needed. Chromium does not run in the factory process.",
    args: { url: sdk.schema.str({ description: "http or https URL" }) },
    run: (args) => openPage(sdk.host.env, sdk.workspace, args.url),
  });
  return {
    name: "browser-use",
    title: "Browser",
    description: "Opens an http or https URL in Chromium inside the side container and returns a text snapshot.",
    extension: sdk.defineExtension({ name: "browser-use" }),
  };
};
