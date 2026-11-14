import { describe, it, expect } from "vitest";
import { build } from "../src/app";

describe("poker debug", () => {
  it("debug table full response", async () => {
    const built = await build();
    const extras = ["p1", "p2", "p3", "p4", "p5"].map((n) => `00000000-0000-4000-8000-0000000000${n.slice(1)}`);
    const ALICE = "00000000-0000-4000-8000-00000000c0c0";
    const BOB = "00000000-0000-4000-8000-00000000c0c1";
    
    // Join ALICE
    const res1 = await built.app.inject({
      method: "POST",
      url: "/v1/games/poker/table/join",
      headers: { "x-user-id": ALICE, "content-type": "application/json" },
      payload: JSON.stringify({ userId: ALICE }),
    });
    console.log("ALICE join status:", res1.statusCode, "body:", JSON.stringify(res1.json()));
    
    // Join extras
    for (const user of [ALICE, ...extras]) {
      await built.app.inject({
        method: "POST",
        url: "/v1/games/poker/table/join",
        headers: { "x-user-id": user, "content-type": "application/json" },
        payload: JSON.stringify({ userId: user }),
      });
    }
    console.log("Table should now have 6 seats");
    
    // Try BOB
    const resFull = await built.app.inject({
      method: "POST",
      url: "/v1/games/poker/table/join",
      headers: { "x-user-id": BOB, "content-type": "application/json" },
      payload: JSON.stringify({ userId: BOB }),
    });
    const body = resFull.json();
    console.log("BOB join status:", resFull.statusCode);
    console.log("BOB join body:", JSON.stringify(body, null, 2));
    console.log("body.error:", body.error);
    console.log("body.error?.code:", body.error?.code);
    console.log("body.error?.message:", body.error?.message);
    
    await built.close();
  });
});
