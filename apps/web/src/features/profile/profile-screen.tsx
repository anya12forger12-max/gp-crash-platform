import { useEffect, useState } from "react";
import { useSelector } from "react-redux";
import { Button, Card, SectionTitle, Skeleton, ErrorState, Avatar, Input, Badge } from "@gp/ui";
import type { RootState } from "../../app/store.js";
import { useNavigate } from "react-router-dom";
import { endpoints } from "../../api/client.js";

export function ProfileScreen() {
  const { user } = useSelector((s: RootState) => s.session);
  const navigate = useNavigate();
  const [profile, setProfile] = useState<{
    username: string;
    name?: string;
    email?: string;
    phone?: string;
    address?: string;
    createdAt?: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [username, setUsername] = useState("");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [address, setAddress] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    endpoints.profile()
      .then((p) => {
        setProfile(p);
        setUsername(p.username);
        setName(p.name ?? "");
        setPhone(p.phone ?? "");
        setAddress(p.address ?? "");
      })
      .catch((e) => setError(e instanceof Error ? e.message : "Could not load profile"));
  }, []);

  if (error) return <ErrorState message={error} onRetry={() => window.location.reload()} />;
  if (!profile) return <div className="p-3"><Skeleton className="h-40" /></div>;

  return (
    <div className="flex flex-col gap-4 p-3">
      <SectionTitle>Profile</SectionTitle>
      <Card className="flex flex-col items-center gap-3 p-4">
        <Avatar name={profile.username} size={64} />
        <p className="text-[var(--text-lg)] font-bold">{profile.username}</p>
        <Badge tone="warning">{user?.vipTier ?? "Bronze"} VIP</Badge>
      </Card>

      <Card className="flex flex-col gap-2 p-4">
        <Row label="Username" value={profile.username} />
        <Row label="Name" value={profile.name ?? "—"} />
        <Row label="Email" value={profile.email ?? "—"} />
        <Row label="Phone" value={profile.phone ?? "—"} />
        <Row label="Address" value={profile.address ?? "—"} />
        <Row label="Member since" value={profile.createdAt ? new Date(profile.createdAt).toLocaleDateString() : "—"} />
      </Card>

      <Card className="flex flex-col gap-3 p-4">
        {editing ? (
          <>
            <Input label="Username" value={username} onChange={(e) => setUsername(e.target.value)} />
            <Input label="Name" value={name} onChange={(e) => setName(e.target.value)} />
            <Input
              label="Phone"
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value.replace(/\D/g, "").slice(0, 20))}
              placeholder="+1 555 000 0000"
            />
            <Input label="Address" value={address} onChange={(e) => setAddress(e.target.value)} />
            <div className="flex gap-2">
              <Button
                className="flex-1"
                loading={saving}
                disabled={username.trim().length < 3}
                onClick={async () => {
                  setSaving(true);
                  try {
                    const p = await endpoints.updateProfile({
                      username: username.trim(),
                      name: name.trim() || undefined,
                      phone: phone.trim() || undefined,
                      address: address.trim() || undefined,
                    });
                    setProfile(p);
                    setUsername(p.username);
                    setName(p.name ?? "");
                    setPhone(p.phone ?? "");
                    setAddress(p.address ?? "");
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
