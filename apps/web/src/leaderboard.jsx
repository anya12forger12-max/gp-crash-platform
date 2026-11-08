import { createContext, useContext, useState, useEffect } from "react";
import { API_BASE } from "./auth";

const LeaderboardContext = createContext(null);

export function useLeaderboard() {
  const context = useContext(LeaderboardContext);
  if (!context) {
    throw new Error("useLeaderboard must be used within a LeaderboardProvider");
  }
  return context;
}

export function LeaderboardProvider({ children }) {
  const [entries, setEntries] = useState([]);
  const [userStats, setUserStats] = useState(null);

  const loadLeaderboard = async (gameType) => {
    try {
      const res = await fetch(`${API_BASE}/v1/leaderboard/${gameType}`);
      const data = await res.json();
      setEntries(data.entries || []);
    } catch (err) {
      console.error("Failed to load leaderboard:", err);
    }
  };

  const loadUserStats = async () => {
    try {
      const token = localStorage.getItem("gg_token");
      const res = await fetch(`${API_BASE}/v1/leaderboard/me`, {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });
      const data = await res.json();
      setUserStats(data.stats);
    } catch (err) {
      console.error("Failed to load user stats:", err);
    }
  };

  useEffect(() => {
    loadLeaderboard("crash");
    loadUserStats();
  }, []);

  return (
    <LeaderboardContext.Provider value={{ entries, userStats, loadLeaderboard, loadUserStats }}>
      {children}
    </LeaderboardContext.Provider>
  );
}
