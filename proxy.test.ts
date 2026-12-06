import { type NextFetchEvent, NextRequest, NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { session, protect, handshake } = vi.hoisted(() => ({
  session: vi.fn(),
  protect: vi.fn(),
  handshake: vi.fn(),
}));

vi.mock("@clerk/nextjs/server", async (importOriginal) => {
  const { createRouteMatcher } = await importOriginal<typeof import("@clerk/nextjs/server")>();
  return {
    createRouteMatcher,
    clerkMiddleware: (handler: (auth: typeof session & { protect: typeof protect }, request: NextRequest) => Promise<NextResponse | undefined>) =>
      async (request: NextRequest) => handshake() ?? await handler(Object.assign(session, { protect }), request) ?? NextResponse.next(),
  };
});
vi.mock("@/lib/rate-limit/rate-limiter", () => import("./lib/rate-limit/rate-limiter"));
vi.mock("@/lib/rate-limit/config", () => import("./lib/rate-limit/config"));
vi.mock("@/lib/routing/redirect", () => import("./lib/routing/redirect"));

import proxy from "./proxy";

function request(path: string, method = "GET") {
  const event = {} as NextFetchEvent;
  return proxy(new NextRequest(`http://localhost${path}`, { method }), event);
}

describe("Clerk API responses", () => {
  beforeEach(() => {
    vi.stubEnv("DISABLE_RATE_LIMIT", "true");
    handshake.mockReset();
    protect.mockReset();
    session.mockReset();
  });
  afterEach(() => vi.unstubAllEnvs());

  it("returns a readable error for a signed-out upload", async () => {
    session.mockResolvedValue({ userId: null });
    const response = await request("/api/user/resume", "POST");
    expect(response?.status).toBe(401);
    expect(await response?.json()).toEqual({ success: false, error: "Unauthorized" });
    expect(response?.headers.get("location")).toBeNull();
  });

  it("keeps the Clerk redirect on pages and turns it into an auth error for protected APIs", async () => {
    handshake.mockImplementation(() => NextResponse.redirect("https://clerk.example.test/v1/client/handshake"));
    expect((await request("/api/user/resume", "POST"))?.status).toBe(401);
    expect((await request("/onboarding"))?.status).toBe(307);
  });

  it("continues to the upload handler for a signed-in user", async () => {
    session.mockResolvedValue({ userId: "fixture-user" });
    const response = await request("/api/user/resume", "POST");
    expect(response?.headers.get("x-middleware-next")).toBe("1");
  });
});
