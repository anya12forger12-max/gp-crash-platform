import React from "react";
import { apiUrl } from "./api";

const GAME_ENGINE_URL = import.meta.env.VITE_API_URL || "http://localhost:3003";

export const useGameApi = () => {
  const [sessionId, setSessionId] = React.useState<string | null>(null);

  const createSession = async (gameType: string, betAmount: string) => {
    const response = await fetch(`${GAME_ENGINE_URL}/v1/game/sessions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-User-Id": "demo_player",
      },
      body: JSON.stringify({ game_type: gameType, bet_amount: betAmount }),
    });
    const data = await response.json();
    if (data.session_id) setSessionId(data.session_id);
    return data;
  };

  const placeBet = async (sessionId: string, amount: string, cashoutTarget?: string) => {
    if (!sessionId) return { success: false, message: "No active session" };
    const response = await fetch(`${GAME_ENGINE_URL}/v1/game/sessions/${sessionId}/bet`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ session_id: sessionId, amount, cashout_target: cashoutTarget }),
    });
    return response.json();
  };

  const getSession = async (id: string) => {
    const response = await fetch(`${GAME_ENGINE_URL}/v1/game/sessions/${id}`, {
      headers: { "X-User-Id": "demo_player" },
    });
    return response.json();
  };

  return { createSession, placeBet, getSession, sessionId };
};
