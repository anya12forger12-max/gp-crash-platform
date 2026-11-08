import { useLeaderboard } from "../leaderboard";

export default function LeaderboardScreen() {
  const { entries, loadLeaderboard } = useLeaderboard();

  const gameTypes = ["crash", "roulette", "slot", "pictionary", "codenames", "gin-rummy"];
  const [selectedGame, setSelectedGame] = useState("crash");

  return (
    <div className="min-h-screen bg-gatsby-black text-gatsby-cream">
      <div className="max-w-7xl mx-auto px-4 py-8">
        <h1 className="font-artdeco font-bold text-3xl text-gatsby-gold mb-8">Leaderboard</h1>

        <div className="flex gap-2 mb-8">
          {gameTypes.map((game) => (
            <button
              key={game}
              onClick={() => {
                setSelectedGame(game);
                loadLeaderboard(game);
              }}
              className={`px-4 py-2 rounded text-sm font-medium transition-all ${
                selectedGame === game
                  ? "bg-gatsby-gold text-black"
                  : "bg-white/10 text-gatsby-cream hover:bg-white/20 border border-gatsby-gold/30"
              }`}
            >
              {game.charAt(0).toUpperCase() + game.slice(1)}
            </button>
          ))}
        </div>

        <div className="bg-white/5 border border-gatsby-gold/20 rounded-xl overflow-hidden">
          <table className="w-full">
            <thead>
              <tr className="bg-white/10 border-b border-gatsby-gold/20">
                <th className="px-6 py-3 text-left text-gatsby-cream/50 text-sm font-bold">Rank</th>
                <th className="px-6 py-3 text-left text-gatsby-cream/50 text-sm font-bold">Player</th>
                <th className="px-6 py-3 text-left text-gatsby-cream/50 text-sm font-bold">Game</th>
                <th className="px-6 py-3 text-right text-gatsby-cream/50 text-sm font-bold">Score</th>
                <th className="px-6 py-3 text-right text-gatsby-cream/50 text-sm font-bold">Date</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gatsby-gold/10">
              {entries.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-6 py-8 text-center text-gatsby-cream/50">
                    No scores yet. Be the first to play!
                  </td>
                </tr>
              ) : (
                entries.map((entry, index) => (
                  <tr key={entry.id} className="hover:bg-white/5 transition-colors">
                    <td className="px-6 py-3 text-gatsby-gold font-bold text-sm">{index + 1}</td>
                    <td className="px-6 py-3 text-white text-sm">
                      <div className="flex items-center gap-2">
                        <div className="w-6 h-6 rounded-full bg-gatsby-gold flex items-center justify-center text-xs text-black">
                          {entry.username.charAt(0).toUpperCase()}
                        </div>
                        {entry.username}
                      </div>
                    </td>
                    <td className="px-6 py-3 text-gatsby-cream/70 text-sm">{entry.game_type}</td>
                    <td className="px-6 py-3 text-white text-sm font-mono text-right">
                      {entry.score.toLocaleString()}
                    </td>
                    <td className="px-6 py-3 text-gatsby-cream/50 text-sm text-right">
                      {new Date(entry.created_at).toLocaleDateString()}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

import { useState } from "react";
