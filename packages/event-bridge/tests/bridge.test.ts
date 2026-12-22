import { describe, it, expect } from "vitest";
import { EventBridge } from "../src/index";
import { mapAviatorState, mapBetToAviator } from "../src/state.adapter";

describe("EventBridge basic", () => {
  it("should import EventBridge successfully", () => {
    expect(EventBridge).toBeDefined();
  });

  it("should map aviator state", () => {
    const state = mapAviatorState({
      myBets: [{ id: 1, amount: 20 }],
      width: 1500,
      userInfo: {
        balance: 1000,
        userType: true,
        img: "avatar.png",
        userName: "testuser",
        f: { auto: true, betted: false, cashouted: false, betAmount: 20, target: 2 },
        s: { auto: false, betted: false, cashouted: false, betAmount: 20, target: 2 },
      },
      fautoCashoutState: false,
      finState: false,
      fdeState: false,
      fsingle: false,
      fincrease: 0,
      fdecrease: 0,
      fsingleAmount: 0,
      fdefaultBetAmount: 20,
      sautoCashoutState: false,
      sautoCound: 0,
      sincrease: 0,
      sdecrease: 0,
      ssingleAmount: 0,
      sinState: false,
      sdeState: false,
      ssingle: false,
      sdefaultBetAmount: 20,
      myUnityContext: {},
      currentProgress: 0.5,
      unityState: false,
      unityLoading: false,
      currentTarget: 0,
    });

    expect(state.myBets).toHaveLength(1);
    expect(state.userInfo.balance).toBe(1000);
    expect(state.currentProgress).toBe(0.5);
  });

  it("should map aviator bet format", () => {
    const betData = { betAmount: 20, target: 2, type: "f", auto: true };
    const result = mapBetToAviator(betData);

    expect(result).toEqual({
      betAmount: 20,
      target: 2,
      type: "f",
      auto: true,
    });
  });
});