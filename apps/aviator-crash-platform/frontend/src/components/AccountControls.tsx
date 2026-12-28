import { useEffect, useState } from "react";
import { apiUrl } from "../lib/api";
import { firebaseEnabled, getFirebaseIdToken, onFirebaseUser, signInWithEmail, registerWithEmail, signOutUser, type AuthUser } from "../lib/firebase";
import { useGameStore } from "../lib/store";
import { unregisterPushToken } from "../lib/push";

type Mode = "sign-in" | "register";

export function AccountControls() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [mode, setMode] = useState<Mode>("sign-in");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const unsub = onFirebaseUser(setUser);
    return unsub;
  }, []);

  if (!firebaseEnabled) return null;

  const signOut = async () => {
    const playerId = useGameStore.getState().playerId;
    // Remove the device token while the auth token is still valid.
    await unregisterPushToken(playerId).catch(() => undefined);
    await signOutUser();
  };

  const deleteAccount = async () => {
    if (!window.confirm("Delete your account and all associated data?")) return;
    const playerId = useGameStore.getState().playerId;
    const token = await getFirebaseIdToken();
    if (!playerId || !token) return;
    try {
      const res = await fetch(apiUrl("/v1/account/delete"), {
        method: "POST",
        headers: { "content-type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ playerId, confirm: "DELETE" }),
      });
      if (!res.ok) throw new Error("Account deletion failed");
      await signOutUser();
    } catch {
      setError("Account deletion failed. Please try again.");
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      if (mode === "sign-in") {
        await signInWithEmail(email, password);
      } else {
        await registerWithEmail(email, password);
      }
      setEmail("");
      setPassword("");
    } catch (err: any) {
      setError(err instanceof Error ? err.message : "Sign-in failed");
    }
  };

  if (user && !user.isAnonymous) {
    return (
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <span style={{ fontSize: 13, color: "var(--text-muted)" }}>
          Signed in as {user.email ?? user.uid}
        </span>
        <button className="action-btn" onClick={signOut}>Sign out</button>
        <button className="action-btn" onClick={deleteAccount}>Delete account</button>
      </div>
    );
  }

  return (
    <form onSubmit={submit} style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
      <select
        value={mode}
        onChange={(e) => setMode(e.target.value as Mode)}
        aria-label="Account mode"
        style={{ background: "var(--bg)", color: "var(--text)" }}
      >
        <option value="sign-in">Sign in</option>
        <option value="register">Create account</option>
      </select>
      <input
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        placeholder="Email"
        type="email"
        required
        style={{ background: "var(--bg)", color: "var(--text)", border: "1px solid var(--border)" }}
      />
      <input
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        placeholder="Password (min 6 chars)"
        type="password"
        required
        minLength={6}
        style={{ background: "var(--bg)", color: "var(--text)", border: "1px solid var(--border)" }}
      />
      <button className="action-btn" type="submit">
        {mode === "sign-in" ? "Sign in" : "Create account"}
      </button>
      {error && <span style={{ fontSize: 12, color: "var(--crash)" }}>{error}</span>}
    </form>
  );
}
