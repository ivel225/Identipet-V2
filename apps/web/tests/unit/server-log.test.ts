import { mkdtempSync, readFileSync, rmSync, writeFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The server-error log.
 *
 * `IDENTIPET_LOG_DIR` points at a fresh temporary directory for every test, so
 * nothing here writes into the working tree — and the module is imported
 * FRESH each time, because the path is read per call but the module registry
 * is not something to leave shared state in.
 */

let dir: string;

async function subject() {
  vi.resetModules();
  return import("@/lib/log/server");
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "identipet-log-"));
  process.env.IDENTIPET_LOG_DIR = dir;
  // The console line is the other half of this function and is not the subject.
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  delete process.env.IDENTIPET_LOG_DIR;
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe("keeping a server failure", () => {
  it("writes one JSON line carrying where, code, status and message", async () => {
    const { logServerError, serverErrorLogPath } = await subject();

    logServerError("createStaffAccount", { code: "email_exists", status: 422, message: "taken" });

    const lines = readFileSync(serverErrorLogPath(), "utf8").trim().split("\n");
    expect(lines).toHaveLength(1);

    const entry = JSON.parse(lines[0]!);
    expect(entry.where).toBe("createStaffAccount");
    expect(entry.code).toBe("email_exists");
    expect(entry.status).toBe(422);
    expect(entry.message).toBe("taken");
    // A timestamp, so "it broke yesterday afternoon" is answerable.
    expect(Date.parse(entry.at)).not.toBeNaN();
  });

  it("appends rather than replacing, because a second failure is not a correction", async () => {
    const { logServerError, serverErrorLogPath } = await subject();

    logServerError("first", { message: "one" });
    logServerError("second", { message: "two" });

    const lines = readFileSync(serverErrorLogPath(), "utf8").trim().split("\n");
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[1]!).where).toBe("second");
  });

  it("records an absent error as nulls rather than refusing to log it", async () => {
    const { logServerError, serverErrorLogPath } = await subject();

    logServerError("somethingWithNoDetail", null);

    const entry = JSON.parse(readFileSync(serverErrorLogPath(), "utf8").trim());
    expect(entry).toMatchObject({ where: "somethingWithNoDetail", code: null, status: null });
  });

  it("rotates a log that has grown past its cap, keeping the previous one", async () => {
    const { logServerError, serverErrorLogPath } = await subject();
    const path = serverErrorLogPath();

    // Just over the 5 MB cap, written directly: the point is the rotation, not
    // the several thousand calls it would take to reach it honestly.
    writeFileSync(path, "x".repeat(5 * 1024 * 1024 + 1), "utf8");
    logServerError("afterRotation", { message: "kept" });

    expect(statSync(`${path}.1`).size).toBeGreaterThan(5 * 1024 * 1024);
    const current = readFileSync(path, "utf8").trim();
    expect(current.split("\n")).toHaveLength(1);
    expect(JSON.parse(current).where).toBe("afterRotation");
  });

  it("stays silent when the log cannot be written, because the request already failed", async () => {
    const { logServerError } = await subject();
    /*
      A path that cannot be created: the directory component is an existing
      FILE. Writing the log must not turn a handled error into an unhandled
      one — the user would get a stack trace instead of the plain sentence the
      caller is about to show them.
    */
    const blocker = join(dir, "blocker");
    writeFileSync(blocker, "not a directory", "utf8");
    process.env.IDENTIPET_LOG_DIR = join(blocker, "nested");

    expect(() => logServerError("unwritable", { message: "still handled" })).not.toThrow();
  });
});
