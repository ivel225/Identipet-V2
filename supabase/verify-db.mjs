import { execFileSync, execSync } from "node:child_process";

// The browser suite mutates test data. Require the REST gateway for the sole
// running local Supabase stack, so browser and SQL tests target the same DB.
let url;
try {
  url = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL);
} catch {
  throw new Error(
    "Set NEXT_PUBLIC_SUPABASE_URL to the local Supabase API before running verify:db.",
  );
}
if (url.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(url.hostname) || !url.port) {
  throw new Error("verify:db requires a loopback Supabase API with a port.");
}
const dbs = execFileSync("docker", ["ps", "--format", "{{.Names}}"], { encoding: "utf8" })
  .split(/\r?\n/)
  .filter((name) => name.startsWith("supabase_db_"));
if (dbs.length !== 1) throw new Error("Start exactly one disposable local Supabase stack.");
const gateway = "supabase_kong_" + dbs[0].slice("supabase_db_".length);
const ports = execFileSync("docker", ["port", gateway, "8000/tcp"], { encoding: "utf8" });
if (!ports.split(/\r?\n/).some((entry) => entry.endsWith(":" + url.port))) {
  throw new Error("The local Supabase API URL does not match the test database's gateway.");
}
const env = { ...process.env, IDENTIPET_DB_CONTAINER: dbs[0], IDENTIPET_E2E: "0" };
for (const command of ["pnpm check:db", "pnpm --filter @identipet/web test:e2e:db"]) {
  try {
    execSync(command, { stdio: "inherit", env });
  } catch (failure) {
    process.exit(failure.status || 1);
  }
}
