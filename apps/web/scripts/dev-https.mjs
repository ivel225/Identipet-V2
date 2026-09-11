/**
 * The development server for the physical phone test, over HTTPS, against the
 * local database.
 *
 *   node apps/web/scripts/dev-https.mjs
 *
 * ## Why HTTPS
 *
 * Web NFC exists only on a secure origin, and a phone reaches this machine as
 * `https://<lan-ip>:3000` or not at all. The key and certificate are the
 * self-signed pair in `apps/web/certificates/` (gitignored; see HANDOFF §8 for
 * the command that makes them). Passing them explicitly is what stops
 * `next dev --experimental-https` from running `mkcert`, which would install a
 * root certificate into the operating system.
 *
 * ## Why the local database, not fixtures
 *
 * Fixture data lives in the server's memory. The first physical test lost a
 * tag that had been written and confirmed, because the server was restarted
 * to run the test suite: the chip kept its code and the register forgot it,
 * so the next scan said "not registered". Against the local Supabase database
 * a restart loses nothing.
 *
 * Set here, for this server only, rather than in `.env.local`: Next does not
 * let a `.env` file override a variable already in the environment, so the
 * ordinary `pnpm dev` stays on fixtures and the E2E suite is untouched.
 */

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const web = join(dirname(fileURLToPath(import.meta.url)), "..");
const key = join(web, "certificates", "dev-key.pem");
const cert = join(web, "certificates", "dev-cert.pem");

if (!existsSync(key) || !existsSync(cert)) {
  console.error(
    "No development certificate in apps/web/certificates/.\n" +
      "Generate one first — the openssl command is in HANDOFF section 8.\n",
  );
  process.exit(2);
}

const child = spawn(
  "pnpm",
  [
    "exec",
    "next",
    "dev",
    "--experimental-https",
    "--experimental-https-key",
    key,
    "--experimental-https-cert",
    cert,
  ],
  {
    cwd: web,
    stdio: "inherit",
    shell: true,
    env: { ...process.env, IDENTIPET_DATA_SOURCE: "supabase" },
  },
);

child.on("exit", (code) => process.exit(code ?? 0));
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => child.kill(signal));
}
