import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchPublicUrl } from "./safe-fetch";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("fetchPublicUrl", () => {
  it("returns the body text for a normal response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("hello", { status: 200 })),
    );
    const res = await fetchPublicUrl("https://example.com/job");
    expect(res.ok).toBe(true);
    await expect(res.text()).resolves.toBe("hello");
  });

  it("times out a slow-drip body, not just slow headers", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("partial"));
            init.signal?.addEventListener("abort", () => {
              controller.error(new DOMException("Aborted", "AbortError"));
            });
          },
        });
        return new Response(body, { status: 200 });
      }),
    );
    const res = await fetchPublicUrl("https://example.com/job", { timeoutMs: 20 });
    await expect(res.text()).rejects.toThrow("That page took too long to respond.");
  });
});
