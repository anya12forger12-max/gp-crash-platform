import { Link, useNavigate } from "react-router-dom";
import { useAuth } from "../auth";
import { useChat } from "../chat";

export default function Navbar({ showChat, setShowChat }) {
  const { user, logout } = useAuth();
  const { connected } = useChat();
  const navigate = useNavigate();

  return (
    <nav className="fixed top-0 w-full bg-gatsby-black border-b border-gatsby-gold z-50">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex justify-between h-16 items-center">
          <div className="flex-shrink-0 flex items-center gap-2">
            <div className="w-8 h-8 bg-gatsby-gold rounded flex items-center justify-center">
              <span className="text-black font-bold text-xs font-artdeco">G</span>
            </div>
            <span className="font-artdeco font-bold text-xl text-gatsby-gold tracking-wider">
              The Great Gatsby
            </span>
          </div>
          <div className="hidden md:flex gap-6 items-center">
            <Link to="/" className="text-gatsby-gold hover:text-white transition-colors px-3 py-2 rounded hover:bg-white/10">
              Home
            </Link>
            <Link to="/lobby" className="text-white hover:text-gatsby-gold transition-colors px-3 py-2 rounded hover:bg-white/10">
              Games
            </Link>
            <Link to="/leaderboard" className="text-white hover:text-gatsby-gold transition-colors px-3 py-2 rounded hover:bg-white/10">
              Leaderboard
            </Link>
            <Link to="/profile" className="text-white hover:text-gatsby-gold transition-colors px-3 py-2 rounded hover:bg-white/10">
              Profile
            </Link>
          </div>
          <div className="flex items-center gap-4">
            <span className="text-xs text-gatsby-cream/70">
              {connected ? "● Connected" : "○ Disconnected"}
            </span>
            <button
              onClick={() => setShowChat(!showChat)}
              className="px-3 py-2 bg-gatsby-gold text-black rounded hover:bg-white/90 transition-colors font-medium text-sm"
            >
              Chat
            </button>
            <div className="flex items-center gap-2 pl-4 border-l border-gatsby-gold/30">
              <span className="text-sm text-gatsby-cream">{user?.username}</span>
              <button
                onClick={logout}
                className="text-sm text-gatsby-cream hover:text-white transition-colors px-2 py-1 rounded hover:bg-white/10"
              >
                Sign out
              </button>
            </div>
          </div>
        </div>
      </div>
    </nav>
  );
}
