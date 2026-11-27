// `npm run verify`: every check the serial chain ran, scheduled as a dependency graph. Child stdout/stderr stream live; full capture is kept for failure output.
import { spawn } from "node:child_process";

const started = Date.now();
const results = new Map();

function step(name, cmd, after = []) {
  const done = Promise.all(after).then(async (codes) => {
    if (codes.some((code) => code !== 0)) {
      results.set(name, { code: 1, seconds: 0 });
      return 1;
    }
    const t0 = Date.now();
    const { code, out } = await new Promise((resolve) => {
      const child = spawn(cmd[0], cmd.slice(1), { env: { ...process.env, FORCE_COLOR: "0" } });
      let out = "";
      child.stdout.on("data", (d) => {
        out += d;
        process.stdout.write(d);
      });
      child.stderr.on("data", (d) => {
        out += d;
        process.stderr.write(d);
      });
      child.on("error", (e) => resolve({ code: 1, out: String(e) }));
      child.on("close", (code) => resolve({ code: code ?? 1, out }));
    });
    const seconds = (Date.now() - t0) / 1000;
    results.set(name, { code, seconds });
    console.log(`\n=== ${name}: ${code === 0 ? "ok" : `FAILED (exit ${code})`} in ${seconds.toFixed(1)}s ===`);
    if (code !== 0) console.log(out);
    return code;
  });
  return done;
}

const npm = (script) => ["npm", "run", "--silent", script];
const build = step("build", npm("build"));
await Promise.all([
  step("typecheck", npm("typecheck")),
  build,
  step("test", npm("test"), [build]),
  step("test:egress", npm("test:egress")),
  step("boot", ["node", "--import", "./test/support/clean-env.mjs", "test/boot-check.ts"], [build]),
]);

const failed = [...results].filter(([, r]) => r.code !== 0).map(([n]) => n);
console.log(`\nverify: ${(Date.now() - started) / 1000}s total; ` + [...results].map(([n, r]) => `${n} ${r.seconds.toFixed(1)}s`).join(", "));
if (failed.length) {
  console.error(`verify FAILED: ${failed.join(", ")}`);
  process.exit(1);
}
