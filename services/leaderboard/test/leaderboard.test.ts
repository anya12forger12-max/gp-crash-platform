import { describe, it, expect } from "vitest";
import {
  SubmitScoreSchema,
  RecordResultSchema,
  scoreFromResult,
  serviceTokenOk,
} from "../src/app.js";

describe("leaderboard score authority", () => {
  it("refuses a client-supplied score", () => {
    expect(SubmitScoreSchema.safeParse({ game_type: "crash", score: 999999 }).success).toBe(false);
    expect(
      SubmitScoreSchema.safeParse({
        game_type: "crash",
        score: 999999,
        result_id: "11111111-1111-4111-8111-111111111111",
      }).success,
    ).toBe(false);
  });

  it("accepts a reference to a server-owned result", () => {
    expect(
      SubmitScoreSchema.safeParse({
        game_type: "crash",
        result_id: "11111111-1111-4111-8111-111111111111",
      }).success,
    ).toBe(true);
  });

  it("computes the published value from the stored result and caps it", () => {
    expect(scoreFromResult(4200)).toBe(4200);
    expect(scoreFromResult(2_000_000)).toBe(1_000_000);
    expect(scoreFromResult(-1)).toBeNull();
    expect(scoreFromResult("999999")).toBeNull();
  });

  it("only accepts well-formed results from the internal feed", () => {
    expect(
      RecordResultSchema.safeParse({
        id: "11111111-1111-4111-8111-111111111111",
        user_id: "22222222-2222-4222-8222-222222222222",
        username: "player",
        game_type: "crash",
        result_value: 4200,
      }).success,
    ).toBe(true);
    expect(
      RecordResultSchema.safeParse({
        id: "11111111-1111-4111-8111-111111111111",
        user_id: "22222222-2222-4222-8222-222222222222",
        username: "player",
        game_type: "crash",
        result_value: -5,
      }).success,
    ).toBe(false);
  });

  it("guards the internal result feed with the service token", () => {
    const expected = "internal-service-token-0123456789abcdef";
    expect(serviceTokenOk({ "x-service-token": expected }, expected)).toBe(true);
    expect(serviceTokenOk({ "x-service-token": "wrong" }, expected)).toBe(false);
    expect(serviceTokenOk({}, expected)).toBe(false);
    expect(serviceTokenOk({ "x-service-token": expected }, undefined)).toBe(false);
  });
});
