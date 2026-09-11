/**
 * The development server for the physical phone test, over HTTPS, against the
 * local database — plus a plain-HTTP door into it for the field app.
 *
 *   node apps/web/scripts/dev-https.mjs
 *
 *   https://<lan-ip>:3000   the web app, for Chrome on the phone (Web NFC)
 *   http://<lan-ip>:3001    the same server, for the field app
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
 * ## Why the plain-HTTP door on 3001
 *
 * The field app cannot use the HTTPS address. Chrome lets a person tap past a
 * self-signed certificate's warning; an app's network requests cannot, and
 * Android refuses the certificate. Nor can a second, plain-HTTP `next dev` run
 * beside this one — Next allows one dev server per folder. So this process
 * also listens on 3001 and passes every request, unchanged, to the HTTPS
 * server on this machine. One server, one database, two doors.
 *
 * The certificate check is skipped only for that hop, which never leaves the
 * machine: `localhost` to `localhost`, to a certificate made here. Headers pass
 * through as they arrived, so the API's cross-site check still compares a
 * browser's Origin with the host it actually used.
 *
 * ## Why the local database, not fixtures
 *
 * Fixture data lives in the server's memory. The first physical test lost a
 * tag that had been written and confirmed, because the server was restarted
 * to run the test suite: the chip kept its code and the register forgot it,
 * so the next scan said "not registered". Against the local Supabase database
 * a restart loses nothing.
 *
 * `.env.local` now says `supabase` too. This still sets it, so the phone
 * server is on the database whatever that file says; the E2E suite pins its
 * own servers to fixtures in `playwright.config.ts`, because a variable
 * already in the environment beats a `.env` file.
 */

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import tls from "node:tls";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HTTPS_PORT = 3000;
const HTTP_PORT = 3001;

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
    "--port",
    String(HTTPS_PORT),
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

/* ---- The plain-HTTP door ------------------------------------------------ */

const upstreamAgent = new https.Agent({ keepAlive: true, rejectUnauthorized: false });

const door = http.createServer((request, response) => {
  const upstream = https.request(
    {
      host: "localhost",
      port: HTTPS_PORT,
      method: request.method,
      path: request.url,
      agent: upstreamAgent,
      servername: "localhost",
      headers: {
        ...request.headers,
        "x-forwarded-proto": "http",
        "x-forwarded-for": request.socket.remoteAddress ?? "",
      },
    },
    (reply) => {
      response.writeHead(reply.statusCode ?? 502, reply.headers);
      reply.pipe(response);
    },
  );

  upstream.on("error", () => {
    // Most often: the HTTPS server is still starting.
    if (!response.headersSent) {
      response.writeHead(502, { "content-type": "application/json" });
    }
    response.end(
      JSON.stringify({ error: "unavailable", message: "The development server is not ready yet." }),
    );
  });

  request.pipe(upstream);
});

/*
  Websockets are tunnelled too, not refused.

  The field app never opens one, so refusing upgrades looked harmless. It was
  not: a BROWSER that loads a page through this door gets Next's development
  client, which opens `/_next/hmr` and does not finish starting the page
  without it — every button on the page stayed dead and the map never drew.
  So the upgrade request is replayed over TLS to the HTTPS server and the two
  sockets are joined byte for byte.
*/
door.on("upgrade", (request, socket, head) => {
  const upstream = tls.connect(
    { host: "localhost", port: HTTPS_PORT, servername: "localhost", rejectUnauthorized: false },
    () => {
      const lines = [`${request.method} ${request.url} HTTP/${request.httpVersion}`];
      for (let i = 0; i < request.rawHeaders.length; i += 2) {
        lines.push(`${request.rawHeaders[i]}: ${request.rawHeaders[i + 1]}`);
      }
      upstream.write(`${lines.join("\r\n")}\r\n\r\n`);
      if (head && head.length > 0) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    },
  );
  upstream.on("error", () => socket.destroy());
  socket.on("error", () => upstream.destroy());
});

door.on("error", (error) => {
  console.error(`[dev-https] plain-HTTP door on ${HTTP_PORT} could not start: ${error.message}`);
});

door.listen(HTTP_PORT, "0.0.0.0", () => {
  console.log(`[dev-https] field app door: http://<this machine's LAN address>:${HTTP_PORT}`);
});

/* ---- Lifecycle ----------------------------------------------------------- */

child.on("exit", (code) => {
  door.close();
  process.exit(code ?? 0);
});
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    door.close();
    child.kill(signal);
  });
}
