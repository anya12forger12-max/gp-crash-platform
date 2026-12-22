import { useAuth } from "../auth";

export default function ProfileScreen() {
  const { user, logout } = useAuth();
  const [editing, setEditing] = useState(false);
  const [username, setUsername] = useState(user?.username || "");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [address, setAddress] = useState("");
  const [saved, setSaved] = useState(false);

  return (
    <div className="min-h-screen bg-gatsby-black text-gatsby-cream">
      <div className="max-w-2xl mx-auto px-4 py-8">
        <div className="flex justify-between items-center mb-8">
          <h1 className="font-artdeco font-bold text-2xl text-gatsby-gold">Profile</h1>
          <button
            onClick={() => setEditing(!editing)}
            className="text-sm text-gatsby-gold hover:text-white transition-colors"
          >
            {editing ? "Cancel" : "Edit Profile"}
          </button>
        </div>

        <div className="bg-white/5 border border-gatsby-gold/20 rounded-xl p-6">
          <div className="flex items-center gap-4 mb-6">
            <div className="w-16 h-16 bg-gatsby-gold rounded-full flex items-center justify-center text-2xl font-bold text-black">
              {user?.username.charAt(0).toUpperCase()}
            </div>
            <div>
              <h2 className="font-bold text-xl text-white">{user?.username}</h2>
              <p className="text-gatsby-cream/70 text-sm">{user?.email}</p>
            </div>
          </div>

          <div className="space-y-4">
            <div className="flex items-center gap-4 py-3 border-b border-gatsby-gold/20">
              <span className="text-gatsby-cream/70 w-24 text-sm">Username</span>
              {editing ? (
                <input
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  className="flex-1 bg-white/10 border border-gatsby-gold/30 rounded px-3 py-2 text-white focus:outline-none focus:ring-2 focus:ring-gatsby-gold"
                />
              ) : (
                <span className="text-white">{username}</span>
              )}
            </div>
            <div className="flex items-center gap-4 py-3 border-b border-gatsby-gold/20">
              <span className="text-gatsby-cream/70 w-24 text-sm">Name</span>
              {editing ? (
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="flex-1 bg-white/10 border border-gatsby-gold/30 rounded px-3 py-2 text-white focus:outline-none focus:ring-2 focus:ring-gatsby-gold"
                  placeholder="Full name"
                />
              ) : (
                <span className={name ? "text-white" : "text-gatsby-cream/50"}>{name || "—"}</span>
              )}
            </div>
            <div className="flex items-center gap-4 py-3 border-b border-gatsby-gold/20">
              <span className="text-gatsby-cream/70 w-24 text-sm">Phone</span>
              {editing ? (
                <input
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value.replace(/\D/g, "").slice(0, 20))}
                  placeholder="+1 555 000 0000"
                  className="flex-1 bg-white/10 border border-gatsby-gold/30 rounded px-3 py-2 text-white focus:outline-none focus:ring-2 focus:ring-gatsby-gold"
                />
              ) : (
                <span className={phone ? "text-white" : "text-gatsby-cream/50"}>{phone || "—"}</span>
              )}
            </div>
            <div className="flex items-center gap-4 py-3">
              <span className="text-gatsby-cream/70 w-24 text-sm">Address</span>
              {editing ? (
                <input
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  className="flex-1 bg-white/10 border border-gatsby-gold/30 rounded px-3 py-2 text-white focus:outline-none focus:ring-2 focus:ring-gatsby-gold"
                  placeholder="Street address"
                />
              ) : (
                <span className={address ? "text-white" : "text-gatsby-cream/50"}>{address || "—"}</span>
              )}
            </div>
          </div>

          {editing && (
            <div className="mt-6 flex gap-3">
              <button
                onClick={async (e) => {
                  e.preventDefault();
                  setSaved(true);
                  setTimeout(() => setSaved(false), 2000);
                  setEditing(false);
                }}
                className="flex-1 bg-gatsby-gold text-black font-bold py-3 rounded hover:bg-white/90 transition-colors"
              >
                Save Changes
              </button>
              <button
                onClick={() => setEditing(false)}
                className="flex-1 border border-gatsby-gold/30 text-gatsby-gold py-3 rounded hover:bg-white/10 transition-colors"
              >
                Cancel
              </button>
            </div>
          )}
          {saved && (
            <p className="mt-3 text-center text-xs text-gatsby-gold font-medium animate-pulse">
              Saved ✓
            </p>
          )}
        </div>
      </div>

      <div className="mt-8 bg-white/5 border border-gatsby-gold/20 rounded-xl p-6">
        <h3 className="font-bold text-gatsby-gold mb-4">Account Actions</h3>
        <button
          onClick={logout}
          className="w-full py-3 border border-red-500/30 text-red-400 rounded hover:bg-red-500/10 transition-colors"
        >
          Sign Out
        </button>
      </div>
    </div>
  );
}
