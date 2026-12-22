import { Link } from "react-router-dom";

export default function LandingScreen() {
  return (
    <div className="min-h-screen bg-gatsby-black text-gatsby-cream flex flex-col">
      {/* Hero Section */}
      <div className="flex-1 flex flex-col justify-center items-center px-4 pt-20 pb-10">
        <div className="text-center max-w-2xl">
          <h1 className="font-artdeco font-bold text-5xl md:text-7xl text-gatsby-gold mb-6 tracking-tighter leading-tight">
            The Great Gatsby
          </h1>
          <p className="text-xl md:text-2xl mb-8 font-light italic">
            Step into the Roaring Twenties. Real-time multiplayer gaming in
            style.
          </p>
          <div className="flex flex-col sm:flex-row gap-4 justify-center">
            <Link
              to="/login"
              className="px-8 py-4 bg-gatsby-gold text-black font-bold font-artdeco rounded hover:bg-white/90 transition-colors text-lg"
            >
              Sign In
            </Link>
            <Link
              to="/register"
              className="px-8 py-4 border-2 border-gatsby-gold text-gatsby-gold font-bold font-artdeco rounded hover:bg-white/10 transition-colors text-lg"
            >
              Create Account
            </Link>
          </div>
        </div>
      </div>

      {/* Features */}
      <div className="bg-white/5 border-t border-gatsby-gold/20 py-16 px-4">
        <div className="max-w-7xl mx-auto">
          <h2 className="font-artdeco font-bold text-3xl text-center text-gatsby-gold mb-12">
            The Games
          </h2>
          <div className="grid md:grid-cols-3 gap-8">
            <div className="bg-white/10 p-6 rounded border border-gatsby-gold/20 hover:bg-white/20 transition-colors">
              <h3 className="font-bold text-xl text-white mb-3">Crash</h3>
              <p className="text-gatsby-cream/70 text-sm mb-4">
                Cash out before the crash. Timing is everything.
              </p>
              <span className="inline-block px-3 py-1 bg-gatsby-gold/20 text-gatsby-gold text-xs font-bold rounded border border-gatsby-gold/30">
                Timed Game
              </span>
            </div>
            <div className="bg-white/10 p-6 rounded border border-gatsby-gold/20 hover:bg-white/20 transition-colors">
              <h3 className="font-bold text-xl text-white mb-3">Roulette</h3>
              <p className="text-gatsby-cream/70 text-sm mb-4">
                Place your bets and watch the wheel spin.
              </p>
              <span className="inline-block px-3 py-1 bg-gatsby-gold/20 text-gatsby-gold text-xs font-bold rounded border border-gatsby-gold/30">
                Instant Game
              </span>
            </div>
            <div className="bg-white/10 p-6 rounded border border-gatsby-gold/20 hover:bg-white/20 transition-colors">
              <h3 className="font-bold text-xl text-white mb-3">Slot</h3>
              <p className="text-gatsby-cream/70 text-sm mb-4">
                Spin the reels and hope for luck.
              </p>
              <span className="inline-block px-3 py-1 bg-gatsby-gold/20 text-gatsby-gold text-xs font-bold rounded border border-gatsby-gold/30">
                Instant Game
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Footer */}
      <div className="bg-black py-8 border-t border-gatsby-gold/20">
        <div className="max-w-7xl mx-auto px-4 text-center">
          <p className="text-gatsby-cream/50 text-sm">
            &copy; 2026 The Great Gatsby Gaming Platform. Built for the Roaring Twenties.
          </p>
        </div>
      </div>
    </div>
  );
}
