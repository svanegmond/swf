import { spawn } from "node:child_process";

const started = Date.now();

async function run(name, args) {
  const start = Date.now();
  const code = await new Promise((resolve) => {
    const child = spawn(args[0], args.slice(1), { env: { ...process.env, FORCE_COLOR: "0" } });
    child.stdout.on("data", (data) => process.stdout.write(data));
    child.stderr.on("data", (data) => process.stderr.write(data));
    child.on("error", (error) => {
      console.error(error);
      resolve(1);
    });
    child.on("close", (status) => resolve(status ?? 1));
  });
  const seconds = (Date.now() - start) / 1000;
  console.log(`\n=== ${name}: ${code === 0 ? "ok" : `FAILED (exit ${code})`} in ${seconds.toFixed(1)}s ===`);
  return { name, code, seconds };
}

const results = await Promise.all([
  run("typecheck", ["npm", "run", "--silent", "typecheck"]),
  run("test", ["npm", "run", "--silent", "test"]),
]);
const failed = results.filter((result) => result.code !== 0).map((result) => result.name);
console.log(`\nverify: ${(Date.now() - started) / 1000}s total; ` + results.map(({ name, seconds }) => `${name} ${seconds.toFixed(1)}s`).join(", "));
if (failed.length) {
  console.error(`verify FAILED: ${failed.join(", ")}`);
  process.exit(1);
}
