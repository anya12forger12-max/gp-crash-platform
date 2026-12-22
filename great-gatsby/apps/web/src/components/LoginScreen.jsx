import { useState } from "react";
import { useAuth } from "../auth";
import { useNavigate } from "react-router-dom";

export default function LoginScreen() {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const { login } = useAuth();
  const navigate = useNavigate();

  const handleSubmit = async (e) => {
    e.preventDefault();
    setLoading(true);
    setError("");
    try {
      await login(username, password);
      navigate("/lobby");
    } catch (err) {
      setError(err.message || "Login failed");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-gatsby-black flex items-center justify-center px-4">
      <div className="max-w-md w-full bg-white/5 border border-gatsby-gold/30 rounded-xl p-8 shadow-[0_0_30px_rgba(212,175,55,0.1)]">
        <div className="text-center mb-8">
          <div className="w-12 h-12 bg-gatsby-gold rounded flex items-center justify-center mx-auto mb-4">
            <span className="text-black font-bold font-artdeco">G</span>
          </div>
          <h2 className="font-artdeco font-bold text-2xl text-gatsby-gold">Welcome Back</h2>
          <p className="text-gatsby-cream/70 text-sm">Sign in to your account</p>
        </div>

        {error && (
          <div className="mb-6 p-3 bg-red-900/20 border border-red-500/30 rounded text-red-400 text-sm">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-gatsby-cream mb-1">
              Username
            </label>
            <input
              type="text"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className="w-full px-4 py-2 bg-white/10 border border-gatsby-gold/30 rounded text-white placeholder-gatsby-cream/50 focus:outline-none focus:ring-2 focus:ring-gatsby-gold"
              placeholder="Enter your username"
              required
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-gatsby-cream mb-1">
              Password
            </label>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full px-4 py-2 bg-white/10 border border-gatsby-gold/30 rounded text-white placeholder-gatsby-cream/50 focus:outline-none focus:ring-2 focus:ring-gatsby-gold"
              placeholder="Enter your password"
              required
            />
          </div>
          <button
            type="submit"
            disabled={loading}
            className="w-full py-3 bg-gatsby-gold text-black font-bold font-artdeco rounded hover:bg-white/90 transition-colors disabled:opacity-50"
          >
            {loading ? "Signing in..." : "Sign In"}
          </button>
        </form>

        <p className="mt-6 text-center text-gatsby-cream/70 text-sm">
          Don't have an account?{" "}
          <a href="/register" className="text-gatsby-gold hover:text-white font-medium">
            Create one
          </a>
        </p>
      </div>
    </div>
  );
}
