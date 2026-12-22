import { useState } from "react";
import { useAuth } from "../auth";
import { useNavigate } from "react-router-dom";

export default function RegisterScreen() {
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const { register } = useAuth();
  const navigate = useNavigate();

  const handleSubmit = async (e) => {
    e.preventDefault();
    setLoading(true);
    setError("");
    try {
      await register(username, email, password);
      navigate("/lobby");
    } catch (err) {
      setError(err.message || "Registration failed");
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
          <h2 className="font-artdeco font-bold text-2xl text-gatsby-gold">Create Account</h2>
          <p className="text-gatsby-cream/70 text-sm">Join the Roaring Twenties</p>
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
              placeholder="Choose a username"
              required
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-gatsby-cream mb-1">
              Email
            </label>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full px-4 py-2 bg-white/10 border border-gatsby-gold/30 rounded text-white placeholder-gatsby-cream/50 focus:outline-none focus:ring-2 focus:ring-gatsby-gold"
              placeholder="Enter your email"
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
              placeholder="Create a password"
              required
            />
          </div>
          <button
            type="submit"
            disabled={loading}
            className="w-full py-3 bg-gatsby-gold text-black font-bold font-artdeco rounded hover:bg-white/90 transition-colors disabled:opacity-50"
          >
            {loading ? "Creating account..." : "Create Account"}
          </button>
        </form>

        <p className="mt-6 text-center text-gatsby-cream/70 text-sm">
          Already have an account?{" "}
          <a href="/login" className="text-gatsby-gold hover:text-white font-medium">
            Sign in
          </a>
        </p>
      </div>
    </div>
  );
}
