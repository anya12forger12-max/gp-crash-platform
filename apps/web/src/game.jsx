import { createContext, useContext, useState, useEffect } from "react";
import { API_BASE } from "./auth";

const GameContext = createContext(null);

export function useGame() {
  const context = useContext(GameContext);
  if (!context) {
    throw new Error("useGame must be used within a GameProvider");
  }
  return context;
}

export function GameProvider({ children }) {
  const [sessions, setSessions] = useState([]);
  const [currentSession, setCurrentSession] = useState(null);

  const loadSessions = async () => {
    try {
      const res = await fetch(`${API_BASE}/v1/game/sessions`);
      const data = await res.json();
      setSessions(data.sessions || []);
    } catch (err) {
      console.error("Failed to load sessions:", err);
    }
  };

  const createSession = async (gameType) => {
    try {
      const token = localStorage.getItem("gg_token");
      const res = await fetch(`${API_BASE}/v1/game/sessions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ game_type: gameType }),
      });
      const data = await res.json();
      setCurrentSession(data.session);
      setSessions((prev) => [data.session, ...prev]);
    } catch (err) {
      console.error("Failed to create session:", err);
    }
  };

  const joinSession = async (sessionId) => {
    try {
      const token = localStorage.getItem("gg_token");
      const res = await fetch(`${API_BASE}/v1/game/sessions/${sessionId}/join`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ session_id: sessionId }),
      });
      const data = await res.json();
      setCurrentSession(data.session);
    } catch (err) {
      console.error("Failed to join session:", err);
    }
  };

  useEffect(() => {
    loadSessions();
  }, []);

  return (
    <GameContext.Provider value={{ sessions, currentSession, createSession, joinSession, loadSessions }}>
      {children}
    </GameContext.Provider>
  );
}
