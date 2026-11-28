// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

import { AdminApiError, adminApi, setAdminToken } from "../src/api.js";

/**
 * The admin client used `JSON.parse(await res.text())` unconditionally, even
 * for a non-OK answer. A reverse-proxy HTML 502 therefore threw a raw
 * SyntaxError inside an async onClick, which no action handler caught: the
 * dashboard looked like it had simply ignored the operator.
 */
function reply(status: number, text: string, contentType: string) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ "content-type": contentType }),
    text: async () => text,
  } as Response;
}

const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setAdminToken(null);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("adminApi error handling", () => {
  it("turns an HTML proxy error into a typed error with its status", async () => {
    fetchMock.mockResolvedValue(
      reply(502, "<html><body><h1>Bad Gateway</h1><!-- secret --></body></html>", "text/html"),
    );

    const error = await adminApi("/v1/admin/withdrawals").catch((e: unknown) => e);

    expect(error).toBeInstanceOf(AdminApiError);
    expect((error as AdminApiError).status).toBe(502);
    expect((error as AdminApiError).code).toBe("REQUEST_FAILED");
    expect((error as AdminApiError).message).not.toMatch(/<[^>]*>/);
    expect((error as AdminApiError).message).not.toMatch(/SyntaxError/);
  });

  it("uses the server code and message from a JSON error envelope", async () => {
    fetchMock.mockResolvedValue(
      reply(403, JSON.stringify({ error: { code: "FORBIDDEN", message: "finance role required" } }), "application/json"),
    );

    const error = await adminApi("/v1/admin/bundles").catch((e: unknown) => e);

    expect(error).toBeInstanceOf(AdminApiError);
    expect((error as AdminApiError).status).toBe(403);
    expect((error as AdminApiError).code).toBe("FORBIDDEN");
    expect((error as AdminApiError).message).toBe("finance role required");
  });

  it("strips markup and control characters from an error message", async () => {
    fetchMock.mockResolvedValue(
      reply(400, JSON.stringify({ error: { code: "BAD", message: "<script>alert(1)</script>\n\u0007 go" } }), "application/json"),
    );

    const error = (await adminApi("/bad").catch((e: unknown) => e)) as AdminApiError;
    expect(error.message).not.toMatch(/<|script|\n/);
    expect(error.message).not.toContain("\u0007");
    expect(error.message).toContain("alert(1)");
  });

  it("rejects a 200 whose body is not JSON instead of returning an empty result", async () => {
    fetchMock.mockResolvedValue(reply(200, "<html>login</html>", "text/html"));

    const error = (await adminApi("/v1/admin/config").catch((e: unknown) => e)) as AdminApiError;
    expect(error).toBeInstanceOf(AdminApiError);
    expect((error as AdminApiError).code).toBe("INVALID_RESPONSE");
    expect((error as AdminApiError).status).toBe(200);
  });

  it("returns the data envelope on success", async () => {
    fetchMock.mockResolvedValue(reply(200, JSON.stringify({ data: { items: [1, 2] } }), "application/json"));

    expect(await adminApi<{ items: number[] }>("/v1/admin/config")).toEqual({ items: [1, 2] });
  });

  it("sends a bearer token and a JSON body on privileged mutations", async () => {
    setAdminToken("admin-token");
    fetchMock.mockResolvedValue(reply(200, JSON.stringify({ data: { ok: true } }), "application/json"));

    await adminApi("/v1/admin/withdrawals/w%2F1/approve", { method: "POST", body: { note: "checked" } });

    const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
    expect(url).toContain("/v1/admin/withdrawals/w%2F1/approve");
    expect(init.method).toBe("POST");
    expect(init.headers).toMatchObject({ authorization: "Bearer admin-token", "content-type": "application/json" });
    expect(init.body).toBe(JSON.stringify({ note: "checked" }));
  });
});
