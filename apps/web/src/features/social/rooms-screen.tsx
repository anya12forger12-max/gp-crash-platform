import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { AsyncState, Button, Card, InlineMessage, SectionTitle } from "@gp/ui";
import { endpoints } from "../../api/client.js";

type ChatRoom = Awaited<ReturnType<typeof endpoints.chatRooms>>["rooms"][number];
type PokerTable = Awaited<ReturnType<typeof endpoints.pokerTable>>;

export function RoomsScreen() {
  const navigate = useNavigate();
  const [rooms, setRooms] = useState<ChatRoom[] | null>(null);
  const [poker, setPoker] = useState<PokerTable | null>(null);
  const [newName, setNewName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    setError(null);
    try {
      const [r, p] = await Promise.all([endpoints.chatRooms(), endpoints.pokerTable()]);
      setRooms(r.rooms);
      setPoker(p);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load rooms");
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function createRoom() {
    const name = newName.trim();
    if (!name) return;
    setBusy(true);
    setError(null);
    try {
      await endpoints.createChatRoom(name);
      setNewName("");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not create room");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="neo2077 min-h-full bg-[#07090D] text-[#F3F6FC] p-4">
      <div className="mx-auto max-w-4xl">
        <div className="mb-4 flex items-center justify-between">
          <h1 className="text-2xl font-black">Rooms</h1>
          <Link to="/social" className="gp-focus-ring gp-pressable inline-flex min-h-11 items-center text-sm text-[#00E5FF]">Back to hub</Link>
        </div>

        {error ? <InlineMessage tone="error" className="mb-3">{error}</InlineMessage> : null}

        <Card className="mb-4 border border-[#FF2DAA]/20 bg-[#10141C] p-4">
          <SectionTitle>Shared tables</SectionTitle>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-xl border border-[#FF2DAA]/15 bg-[#07090D]/60 p-3">
              <p className="font-semibold">Poker table</p>
              <p className="mt-1 text-xs text-[#9AA8C7]">
                {poker ? `${poker.view?.seats.length ?? 0} seated · ${poker.view?.status ?? "loading"}` : "Loading…"}
              </p>
              <Button className="mt-3" size="sm" onClick={() => navigate("/poker")}>Open table</Button>
            </div>
            <div className="rounded-xl border border-[#FF2DAA]/15 bg-[#07090D]/60 p-3">
              <p className="font-semibold">Crash room</p>
              <p className="mt-1 text-xs text-[#9AA8C7]">Live multiplier round · server-authoritative</p>
              <Button className="mt-3" size="sm" onClick={() => navigate("/crash")}>Open room</Button>
            </div>
          </div>
        </Card>

        <Card className="border border-[#00E5FF]/20 bg-[#10141C] p-4">
          <SectionTitle>Create a chat room</SectionTitle>
          <div className="flex gap-2">
            <input
              value={newName}
              onChange={(e) => setNewName(e.target.value.slice(0, 64))}
              placeholder="Room name"
              aria-label="Room name"
              className="gp-input h-11 flex-1 rounded-xl border border-[#00E5FF]/30 bg-[#07090D] px-3 text-[#F3F6FC]"
            />
            <Button onClick={() => void createRoom()} loading={busy} disabled={!newName.trim()}>
              Create
            </Button>
          </div>
        </Card>

        <Card className="mt-4 border border-[#00E5FF]/20 bg-[#10141C] p-4">
          <SectionTitle>Chat rooms</SectionTitle>
          <AsyncState
            loading={rooms === null}
            empty={(rooms?.length ?? 0) === 0}
            emptyIcon="💬"
            emptyTitle="No rooms yet"
            emptyMessage="Create the first one above."
            rows={3}
          >
            <ul className="flex flex-col gap-2">
              {(rooms ?? []).map((room) => (
                <li key={room.id} className="flex items-center justify-between rounded-xl border border-[#00E5FF]/15 bg-[#07090D]/60 p-3">
                  <div>
                    <p className="font-semibold">{room.name}</p>
                    <p className="text-xs text-[#9AA8C7]">Created {new Date(room.created_at).toLocaleString()}</p>
                  </div>
                  <Button size="sm" variant="ghost" onClick={() => navigate(`/chat/${room.id}`)}>Open</Button>
                </li>
              ))}
            </ul>
          </AsyncState>
        </Card>
      </div>
    </div>
  );
}
