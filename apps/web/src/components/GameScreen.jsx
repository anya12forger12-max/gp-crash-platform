import { useGame } from "../game";

export default function GameScreen() {
  const { currentSession } = useGame();

  if (!currentSession) {
    return (
      <div className="min-h-screen bg-gatsby-black flex items-center justify-center">
        <p className="text-gatsby-cream/70">No active game session</p>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gatsby-black text-gatsby-cream">
      <header className="bg-gatsby-black/50 border-b border-gatsby-gold/20 px-6 py-4">
        <div className="max-w-7xl mx-auto flex justify-between items-center">
          <div>
            <h1 className="font-artdeco font-bold text-xl text-gatsby-gold">
              {currentSession.game_type.toUpperCase()}
            </h1>
            <p className="text-gatsby-cream/70 text-sm">
              Session {currentSession.id.slice(0, 8)}
            </p>
          </div>
          <div className="text-right">
            <span className="inline-flex items-center gap-2 px-3 py-1 bg-gatsby-gold/20 text-gatsby-gold text-xs font-bold rounded border border-gatsby-gold/30">
              <span className="w-2 h-2 bg-green-400 rounded-full animate-pulse" />
              {sessionStatusLabel(currentSession.status)}
            </span>
          </div>
        </div>
      </header>

      <div className="max-w-7xl mx-auto px-6 py-8">
        <div className="grid lg:grid-cols-3 gap-8">
          <div className="lg:col-span-2">
            <div className="bg-white/5 border border-gatsby-gold/20 rounded-xl p-6 h-[500px] flex items-center justify-center">
              <div className="text-center">
                <div className="w-20 h-20 bg-gatsby-gold/10 rounded-full flex items-center justify-center mx-auto mb-4">
                  <span className="text-gatsby-gold text-4xl">🎮</span>
                </div>
                <p className="text-gatsby-cream/70">Game in progress</p>
              </div>
            </div>
          </div>
          <div className="lg:col-span-1">
            <div className="bg-white/5 border border-gatsby-gold/20 rounded-xl p-6">
              <h3 className="font-bold text-gatsby-gold mb-4">Game Info</h3>
              <div className="space-y-4">
                <div className="flex justify-between text-sm">
                  <span className="text-gatsby-cream/70">Game Type</span>
                  <span className="text-white">{currentSession.game_type}</span>
                </div>
                <div className="flex justify-between text-sm">
                  <span className="text-gatsby-cream/70">Status</span>
                  <span className="text-gatsby-gold">{currentSession.status}</span>
                </div>
                <div className="flex justify-between text-sm">
                  <span className="text-gatsby-cream/70">Host</span>
                  <span className="text-white">You</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function sessionStatusLabel(status) {
  switch (status) {
    case "waiting":
      return "Waiting";
    case "active":
      return "Active";
    case "ended":
      return "Ended";
    default:
      return status;
  }
}
