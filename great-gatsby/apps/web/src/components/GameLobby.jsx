import { useGame } from "../game";
import { Link } from "react-router-dom";

export default function GameLobby() {
  const { sessions, createSession, loadSessions } = useGame();

  const gameTypes = [
    { code: "crash", name: "Crash", type: "Timed" },
    { code: "roulette", name: "Roulette", type: "Instant" },
    { code: "slot", name: "Slot", type: "Instant" },
    { code: "pictionary", name: "Pictionary", type: "Multiplayer" },
    { code: "codenames", name: "Codenames", type: "Multiplayer" },
    { code: "gin-rummy", name: "Gin Rummy", type: "Multiplayer" },
  ];

  return (
    <div className="min-h-screen bg-gatsby-black text-gatsby-cream">
      <div className="max-w-7xl mx-auto px-4 py-8">
        <div className="flex justify-between items-end mb-8">
          <div>
            <h1 className="font-artdeco font-bold text-3xl text-gatsby-gold">Game Lobby</h1>
            <p className="text-gatsby-cream/70 text-sm">Choose your game and place your bets</p>
          </div>
          <button
            onClick={loadSessions}
            className="text-sm text-gatsby-gold hover:text-white transition-colors"
          >
            ↻ Refresh
          </button>
        </div>

        <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-6">
          {gameTypes.map((game) => (
            <div
              key={game.code}
              onClick={() => createSession(game.code)}
              className="bg-white/5 p-6 rounded-xl border border-gatsby-gold/20 hover:bg-white/10 hover:border-gatsby-gold/40 transition-all cursor-pointer group"
            >
              <div className="flex justify-between items-start mb-4">
                <span className="font-bold text-lg text-white">{game.name}</span>
                <span className="text-xs bg-gatsby-gold/20 text-gatsby-gold px-2 py-1 rounded font-bold">
                  {game.type}
                </span>
              </div>
              <div className="h-1 bg-gatsby-gold/20 rounded-full overflow-hidden">
                <div className="h-full bg-gatsby-gold w-full animate-pulse" />
              </div>
              <p className="mt-3 text-gatsby-cream/60 text-sm">
                Join or create a {game.name} session
              </p>
            </div>
          ))}
        </div>

        {sessions.length > 0 && (
          <div className="mt-12">
            <h2 className="font-artdeco font-bold text-xl text-gatsby-gold mb-4">
              Active Sessions
            </h2>
            <div className="bg-white/5 border border-gatsby-gold/20 rounded-xl p-4">
              <table className="w-full text-left">
                <thead>
                  <tr className="text-gatsby-cream/50 text-sm border-b border-gatsby-gold/20 pb-2">
                    <th className="font-bold">Game</th>
                    <th className="font-bold">Status</th>
                    <th className="font-bold">Players</th>
                    <th className="font-bold text-right">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {sessions.map((session) => (
                    <tr key={session.id} className="py-3 border-b border-gatsby-gold/10 last:border-0">
                      <td className="text-gatsby-cream">{session.game_type}</td>
                      <td className="text-gatsby-gold font-medium">{session.status}</td>
                      <td className="text-gatsby-cream/70">1</td>
                      <td className="text-right">
                        <Link
                          to={`/game/${session.game_type}`}
                          className="text-gatsby-gold hover:text-white font-medium"
                        >
                          Join
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
