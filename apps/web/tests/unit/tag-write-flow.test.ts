import { describe, expect, it, vi } from "vitest";
import { classifyTagContents, runWebTagWrite } from "@/lib/nfc/tag-write-flow";

const tag = {
  tagId: "tag-1",
  label: "CDO-000124",
  payload: `identipet:v1:${"ab".repeat(16)}`,
};

function ports(overrides: Record<string, unknown> = {}) {
  const calls: string[] = [];
  const deps = {
    inspect: vi.fn(async () => ({ kind: "blank" as const })),
    issue: vi.fn(async () => {
      calls.push("issue");
      return tag;
    }),
    writeAndReadBack: vi.fn(async (payload: string) => {
      calls.push("write-and-read-back");
      return { payload, chipSerialNumber: null };
    }),
    confirm: vi.fn(async () => {
      calls.push("confirm-and-link");
      return { status: "success" as const, message: "Ready", label: tag.label };
    }),
    release: vi.fn(async () => {
      calls.push("release");
    }),
    onReservation: vi.fn(),
    ...overrides,
  };
  return { calls, deps };
}

describe("one-button web tag write flow", () => {
  it("refuses all unrecognised nonblank data without issuing or writing", async () => {
    const { calls, deps } = ports({
      inspect: vi.fn(async () => classifyTagContents(1, "legacy data", undefined)),
    });

    await expect(
      runWebTagWrite({
        ...deps,
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow(/left alone/i);

    expect(calls).toEqual([]);
    expect(deps.writeAndReadBack).not.toHaveBeenCalled();
  });

  it("refuses malformed IdentiPet-prefixed data", () => {
    expect(classifyTagContents(1, "IdentiPet:v2:bad", undefined)).toMatchObject({
      kind: "occupied",
    });
  });

  it("refuses a tag with records but no text payload", () => {
    expect(classifyTagContents(1, null, undefined)).toMatchObject({
      kind: "occupied",
    });
  });

  it("allows only an empty tag or the exact reservation payload for read-only recovery", () => {
    expect(classifyTagContents(0, null, undefined)).toEqual({ kind: "blank" });
    expect(classifyTagContents(1, tag.payload, tag.payload)).toEqual({
      kind: "same-reservation",
      payload: tag.payload,
    });
  });

  it("issues, writes, reads back, then confirms and links in one invocation", async () => {
    const { calls, deps } = ports();

    const result = await runWebTagWrite({
      ...deps,
      signal: new AbortController().signal,
    });

    expect(calls).toEqual(["issue", "write-and-read-back", "confirm-and-link"]);
    expect(deps.writeAndReadBack).toHaveBeenCalledWith(tag.payload, false, expect.any(AbortSignal));
    expect(deps.inspect).toHaveBeenCalledOnce();
    expect(result.status).toBe("success");
    expect(deps.release).not.toHaveBeenCalled();
  });

  it("binds a new reservation to the serial number observed on its blank tag", async () => {
    const onReservation = vi.fn();
    const { deps } = ports({
      inspect: vi.fn(async () => ({ kind: "blank" as const, serialNumber: "  chip-A  " })),
      onReservation,
    });

    await runWebTagWrite({ ...deps, signal: new AbortController().signal });

    expect(onReservation).toHaveBeenCalledWith(tag, "chip-A");
  });

  it("refuses an occupied IdentiPet tag before issuing a reservation", async () => {
    const { calls, deps } = ports({
      inspect: vi.fn(async () => ({
        kind: "occupied" as const,
        message: "Tag already belongs to a pet.",
      })),
    });

    await expect(runWebTagWrite({ ...deps, signal: new AbortController().signal })).rejects.toThrow(
      "Tag already belongs to a pet.",
    );
    expect(calls).toEqual([]);
  });

  it("keeps an interrupted reservation but refuses a different nonblank tag on retry", async () => {
    const { calls, deps } = ports({
      inspect: vi.fn(async () => classifyTagContents(1, "other existing data", tag.payload)),
    });

    await expect(
      runWebTagWrite({
        ...deps,
        signal: new AbortController().signal,
        reservation: tag,
      }),
    ).rejects.toThrow(/cannot be overwritten/i);

    expect(calls).toEqual([]);
    expect(deps.release).not.toHaveBeenCalled();
    expect(deps.writeAndReadBack).not.toHaveBeenCalled();
  });

  it("refuses to write a retained reservation onto a different blank tag", async () => {
    const { calls, deps } = ports({
      inspect: vi.fn(async () => ({ kind: "blank" as const, serialNumber: "chip-B" })),
    });

    await expect(
      runWebTagWrite({
        ...deps,
        signal: new AbortController().signal,
        reservation: tag,
        reservationChipSerialNumber: "chip-A",
      }),
    ).rejects.toThrow(/different tag|left alone|original/i);

    expect(calls).toEqual([]);
    expect(deps.writeAndReadBack).not.toHaveBeenCalled();
    expect(deps.release).not.toHaveBeenCalled();
  });

  it("does not write a blank tag when the retained reservation has no reliable chip ID", async () => {
    const { calls, deps } = ports({
      inspect: vi.fn(async () => ({ kind: "blank" as const, serialNumber: "chip-now-known" })),
    });

    await expect(
      runWebTagWrite({
        ...deps,
        signal: new AbortController().signal,
        reservation: tag,
        reservationChipSerialNumber: null,
      }),
    ).rejects.toThrow(/same tag|left alone|read-back|original/i);

    expect(calls).toEqual([]);
    expect(deps.writeAndReadBack).not.toHaveBeenCalled();
    expect(deps.release).not.toHaveBeenCalled();
  });

  it("refuses to write a retained reservation when the retry reading has no chip ID", async () => {
    const { calls, deps } = ports({
      inspect: vi.fn(async () => ({ kind: "blank" as const, serialNumber: null })),
    });

    await expect(
      runWebTagWrite({
        ...deps,
        signal: new AbortController().signal,
        reservation: tag,
        reservationChipSerialNumber: "chip-A",
      }),
    ).rejects.toThrow(/original|left alone/i);

    expect(calls).toEqual([]);
    expect(deps.writeAndReadBack).not.toHaveBeenCalled();
    expect(deps.release).not.toHaveBeenCalled();
  });

  it("allows a blank retry only when its chip ID matches the retained reservation", async () => {
    const { calls, deps } = ports({
      inspect: vi.fn(async () => ({ kind: "blank" as const, serialNumber: "chip-A" })),
      writeAndReadBack: vi.fn(async (payload: string) => {
        calls.push("write-and-read-back");
        return { payload, chipSerialNumber: "chip-A" };
      }),
    });

    await runWebTagWrite({
      ...deps,
      signal: new AbortController().signal,
      reservation: tag,
      reservationChipSerialNumber: "chip-A",
    });

    expect(calls).toEqual(["write-and-read-back", "confirm-and-link"]);
    expect(deps.writeAndReadBack).toHaveBeenCalledWith(tag.payload, false, expect.any(AbortSignal));
    expect(deps.release).not.toHaveBeenCalled();
  });

  it("binds an exact read-back to the chip that actually received the write", async () => {
    let boundSerialNumber: string | null = null;
    const { deps } = ports({
      inspect: vi.fn(async () => ({ kind: "blank" as const, serialNumber: "chip-A" })),
      writeAndReadBack: vi.fn(async (payload: string) => ({
        payload,
        chipSerialNumber: "chip-B",
      })),
      onReservation: vi.fn((_reservation, serialNumber) => {
        boundSerialNumber = serialNumber;
      }),
    });

    await runWebTagWrite({ ...deps, signal: new AbortController().signal });

    expect(boundSerialNumber).toBe("chip-B");

    const retry = ports({
      inspect: vi.fn(async () => ({ kind: "blank" as const, serialNumber: "chip-A" })),
    });
    await expect(
      runWebTagWrite({
        ...retry.deps,
        signal: new AbortController().signal,
        reservation: tag,
        reservationChipSerialNumber: boundSerialNumber,
      }),
    ).rejects.toThrow(/original|left alone/i);
    expect(retry.deps.writeAndReadBack).not.toHaveBeenCalled();
  });

  it("recovers an exact matching payload without needing a chip ID or rewriting", async () => {
    const { calls, deps } = ports({
      inspect: vi.fn(async () => ({ kind: "same-reservation" as const, payload: tag.payload })),
      issue: vi.fn(),
    });

    await runWebTagWrite({
      ...deps,
      signal: new AbortController().signal,
      reservation: tag,
      reservationChipSerialNumber: null,
    });

    expect(calls).toEqual(["confirm-and-link"]);
    expect(deps.writeAndReadBack).not.toHaveBeenCalled();
    expect(deps.release).not.toHaveBeenCalled();
  });

  it("does not accept a matching payload read from a different known chip", async () => {
    const { calls, deps } = ports({
      inspect: vi.fn(async () => ({
        kind: "same-reservation" as const,
        payload: tag.payload,
        serialNumber: "chip-B",
      })),
      issue: vi.fn(),
    });

    await expect(
      runWebTagWrite({
        ...deps,
        signal: new AbortController().signal,
        reservation: tag,
        reservationChipSerialNumber: "chip-A",
      }),
    ).rejects.toThrow(/different tag/i);

    expect(calls).toEqual([]);
    expect(deps.writeAndReadBack).not.toHaveBeenCalled();
    expect(deps.release).not.toHaveBeenCalled();
  });

  it("releases a reservation cancelled before write starts", async () => {
    const controller = new AbortController();
    const { calls, deps } = ports({
      issue: vi.fn(async () => {
        calls.push("issue");
        controller.abort();
        return tag;
      }),
    });

    await expect(runWebTagWrite({ ...deps, signal: controller.signal })).rejects.toThrow();
    expect(calls).toEqual(["issue", "release"]);
    expect(deps.writeAndReadBack).not.toHaveBeenCalled();
  });

  it("keeps a newly issued reservation recoverable if pre-write release fails", async () => {
    const controller = new AbortController();
    const onReservation = vi.fn();
    const { deps } = ports({
      inspect: vi.fn(async () => ({ kind: "blank" as const, serialNumber: "chip-A" })),
      issue: vi.fn(async () => {
        controller.abort();
        return tag;
      }),
      release: vi.fn(async () => {
        throw new Error("The unused reservation could not be released.");
      }),
      onReservation,
    });

    await expect(runWebTagWrite({ ...deps, signal: controller.signal })).rejects.toThrow(
      "The unused reservation could not be released.",
    );
    expect(onReservation).toHaveBeenCalledWith(tag, "chip-A");
    expect(deps.writeAndReadBack).not.toHaveBeenCalled();
  });

  it("keeps a reservation after writing starts so a retry can finish verification", async () => {
    const { calls, deps } = ports({
      writeAndReadBack: vi.fn(async () => {
        calls.push("write-and-read-back");
        throw new Error("Read-back was interrupted.");
      }),
    });

    await expect(runWebTagWrite({ ...deps, signal: new AbortController().signal })).rejects.toThrow(
      "Read-back was interrupted.",
    );
    expect(calls).toEqual(["issue", "write-and-read-back"]);
    expect(deps.release).not.toHaveBeenCalled();
  });

  it("marks the chip binding uncertain once a write starts and retains the reservation on failure", async () => {
    const bindings: Array<string | null> = [];
    const { deps } = ports({
      inspect: vi.fn(async () => ({ kind: "blank" as const, serialNumber: "chip-A" })),
      onReservation: vi.fn((_reservation, serialNumber) => {
        bindings.push(serialNumber);
      }),
      writeAndReadBack: vi.fn(async () => {
        throw new Error("Write/read-back interrupted.");
      }),
    });

    await expect(runWebTagWrite({ ...deps, signal: new AbortController().signal })).rejects.toThrow(
      "Write/read-back interrupted.",
    );

    expect(bindings).toEqual(["chip-A", null]);
    expect(deps.release).not.toHaveBeenCalled();
  });

  it("recognises the same issued payload on retry and confirms without writing again", async () => {
    const { calls, deps } = ports({
      inspect: vi.fn(async () => ({ kind: "same-reservation" as const, payload: tag.payload })),
      issue: vi.fn(),
    });

    const result = await runWebTagWrite({
      ...deps,
      signal: new AbortController().signal,
      reservation: tag,
    });

    expect(calls).toEqual(["confirm-and-link"]);
    expect(deps.issue).not.toHaveBeenCalled();
    expect(deps.writeAndReadBack).not.toHaveBeenCalled();
    expect(result.status).toBe("success");
  });
});
