import { useEffect, useState } from "react";
import { useSelector } from "react-redux";
import { Button, Card, SectionTitle, Skeleton, ErrorState, Avatar, Input, Badge } from "@gp/ui";
import type { RootState } from "../../app/store.js";
import { useNavigate } from "react-router-dom";
import { endpoints, type UserProfile } from "../../api/client.js";

/**
 * The player's own record.
 *
 * Two things this screen had wrong, both found by reading the live service
 * rather than the client's own types:
 *
 *  * the auth service answers `{ profile }` (services/auth/src/app.ts), not a
 *    bare profile object, so the screen read an envelope and rendered an empty
 *    username;
 *  * the screen offered name, address and phone edits, and the platform stores
 *    none of them that way: the users table has username/email/phone
 *    (services/auth/migrations/001_auth.cjs) and 02_API.md defines
 *    `PATCH /v1/user/profile` as "update username/avatar". The extra fields
 *    were accepted by the request and dropped by the server, so a player could
 *    type a name, press Save and see it disappear on the next load. The screen
 *    now edits what is stored and shows the rest read-only.
 */
export function ProfileScreen() {
  const { user } = useSelector((s: RootState) => s.session);
  const navigate = useNavigate();
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [username, setUsername] = useState("");
  const [avatarUrl, setAvatarUrl] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [summary, setSummary] = useState<{ totalWagered: string; totalPayout: string; net: string } | null>(null);

  useEffect(() => {
    endpoints.profile()
      .then((r) => {
        setProfile(r.profile);
        setUsername(r.profile.username);
        setAvatarUrl(r.profile.avatarUrl ?? "");
      })
      .catch((e) => setError(e instanceof Error ? e.message : "Could not load profile"));
    endpoints.historyBets({ limit: 1 })
      .then((r) => setSummary(r.summary))
      .catch(() => undefined);
  }, []);

  if (error) return <ErrorState message={error} onRetry={() => window.location.reload()} />;
  if (!profile) return <div className="p-3"><Skeleton className="h-40" /></div>;

  return (
    <div className="flex flex-col gap-4 p-3">
      <SectionTitle>Profile</SectionTitle>
      <Card className="flex flex-col items-center gap-3 p-4">
        {profile.avatarUrl ? (
          <img src={profile.avatarUrl} alt="" className="h-16 w-16 rounded-full border border-[var(--border)] object-cover" />
        ) : (
          <Avatar name={profile.username} size={64} />
        )}
        <p className="text-[var(--text-lg)] font-bold">{profile.username}</p>
        <p className="text-xs text-[var(--text-muted)]">Neo-2077 identity card</p>
        <Badge tone="warning">{user?.vipTier ?? "Bronze"} VIP</Badge>
      </Card>

      <Card className="flex flex-col gap-2 p-4">
        <Row label="Username" value={profile.username} />
        <Row label="Email" value={profile.email ?? "—"} />
        <Row label="Phone" value={profile.phone ?? "—"} />
        <Row label="Member since" value={profile.createdAt ? new Date(profile.createdAt).toLocaleDateString() : "—"} />
        {summary ? (
          <>
            <Row label="Lifetime wagered" value={summary.totalWagered} />
            <Row label="Lifetime payout" value={summary.totalPayout} />
            <Row label="Net" value={summary.net} />
          </>
        ) : null}
      </Card>

      <Card className="flex flex-col gap-3 p-4">
        {editing ? (
          <>
            <Input label="Username" value={username} onChange={(e) => setUsername(e.target.value)} />
            <Input label="Avatar URL" value={avatarUrl} onChange={(e) => setAvatarUrl(e.target.value)} />
            <div className="flex gap-2">
              <Button
                className="flex-1"
                loading={saving}
                disabled={username.trim().length < 3}
                onClick={async () => {
                  setSaving(true);
                  try {
                    const r = await endpoints.updateProfile({ username: username.trim(), avatarUrl: avatarUrl.trim() || null });
                    if (r.profile) {
                      setProfile(r.profile);
                      setUsername(r.profile.username);
                    }
                    setEditing(false);
                    setSaved(true);
                    setTimeout(() => setSaved(false), 2000);
                  } catch (e) { setError(e instanceof Error ? e.message : "Could not save"); }
                  finally { setSaving(false); }
                }}
              >
                Save
              </Button>
              <Button variant="ghost" className="flex-1" onClick={() => setEditing(false)}>Cancel</Button>
            </div>
            {saved ? <p role="status" className="text-center text-[var(--text-sm)] text-[var(--success)]">Saved ✓</p> : null}
          </>
        ) : (
          <>
            <Button fullWidth variant="ghost" onClick={() => setEditing(true)}>Edit profile</Button>
            {saved ? <p role="status" className="text-center text-[var(--text-sm)] text-[var(--success)]">Saved ✓</p> : null}
          </>
        )}
      </Card>

      <Button fullWidth variant="ghost" onClick={() => navigate("/settings")}>
        Settings
      </Button>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between">
      <span className="text-[var(--text-sm)] text-[var(--text-muted)]">{label}</span>
      <span className="text-[var(--text-sm)] font-semibold">{value}</span>
    </div>
  );
}
