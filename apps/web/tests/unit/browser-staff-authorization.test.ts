// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const { active, registerDevice, signOut, deviceIsTrusted, redirect } = vi.hoisted(() => ({
  active: { value: true },
  registerDevice: vi.fn(),
  signOut: vi.fn(),
  deviceIsTrusted: vi.fn(),
  redirect: vi.fn(),
}));
vi.mock("@/lib/session/device", () => ({ registerDevice, deviceIsTrusted }));
vi.mock("@/lib/auth/attempts", () => ({
  mayAttemptSignIn: async () => ({ allowed: true }),
  recordFailedSignIn: vi.fn(),
}));
vi.mock("next/navigation", () => ({ redirect }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  bearerToken: async () => null,
  createClient: async () => ({
    auth: {
      signOut,
      signInWithPassword: async () => ({
        data: { session: { access_token: "synthetic" }, user: { id: "staff" } },
      }),
      getUser: async () => ({ data: { user: { id: "staff" } } }),
    },
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: { id: "staff", role: "field_personnel", active: active.value },
          }),
        }),
      }),
    }),
  }),
}));

import { signIn } from "@/app/actions/auth";
import { getSupabaseViewer } from "@/lib/session/supabase-session";

beforeEach(() => {
  vi.clearAllMocks();
  active.value = true;
  deviceIsTrusted.mockResolvedValue(true);
});

describe("browser staff authorization", () => {
  it("refuses an inactive user after password auth and before recording a device", async () => {
    active.value = false;
    const form = new FormData();
    form.set("email", "staff@example.test");
    form.set("password", "synthetic");
    expect(await signIn({ status: "idle" }, form)).toMatchObject({ status: "error" });
    expect(signOut).toHaveBeenCalledWith({ scope: "local" });
    expect(registerDevice).not.toHaveBeenCalled();
    expect(redirect).not.toHaveBeenCalled();
  });

  it("refuses an inactive returning browser session", async () => {
    active.value = false;
    await expect(getSupabaseViewer()).resolves.toBeNull();
  });

  it("continues to check an active returning browser for device revocation", async () => {
    deviceIsTrusted.mockResolvedValue(false);
    await expect(getSupabaseViewer()).resolves.toBeNull();
    expect(deviceIsTrusted).toHaveBeenCalledOnce();
  });
});
