import { useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { AsyncState, Button, Card, InlineMessage } from "@gp/ui";
import { endpoints } from "../../api/client.js";

type Message = Awaited<ReturnType<typeof endpoints.chatMessages>>["messages"][number];

export function ChatRoomScreen() {
  const { roomId } = useParams();
  const room = roomId ?? "";
  const [messages, setMessages] = useState<Message[] | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  async function load() {
    if (!room) return;
    try {
      const r = await endpoints.chatMessages(room, 50);
      setMessages(r.messages.slice().reverse());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load messages");
    }
  }

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 4000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [room]);

  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [messages]);

  async function send() {
    const content = text.trim().slice(0, 4000);
    if (!content || !room) return;
    setBusy(true);
    setError(null);
    try {
      await endpoints.sendChatMessage(room, content);
      setText("");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not send message");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="neo2077 min-h-full bg-[#07090D] text-[#F3F6FC] p-4">
      <div className="mx-auto max-w-3xl">
        <div className="mb-3 flex items-center justify-between">
          <h1 className="text-xl font-black">Chat room</h1>
          <Link to="/rooms" className="gp-focus-ring gp-pressable inline-flex min-h-11 items-center text-sm text-[#00E5FF]">Rooms</Link>
        </div>
        {error ? <InlineMessage tone="error" className="mb-3">{error}</InlineMessage> : null}
        <Card className="border border-[#00E5FF]/20 bg-[#10141C] p-3">
          <div ref={listRef} className="flex max-h-96 flex-col gap-2 overflow-y-auto p-2">
            <AsyncState
              loading={messages === null}
              empty={(messages?.length ?? 0) === 0}
              emptyIcon="💬"
              emptyTitle="No messages yet"
              emptyMessage="Start the conversation."
              rows={3}
            >
              {(messages ?? []).map((m) => (
                <div key={m.id} className="rounded-lg bg-[#07090D]/60 p-2">
                  <p className="text-xs text-[#9B5CFF]">{m.username} · {new Date(m.created_at).toLocaleTimeString()}</p>
                  <p className="text-sm">{m.content}</p>
                </div>
              ))}
            </AsyncState>
          </div>
          <div className="mt-3 flex gap-2 border-t border-[#00E5FF]/15 pt-3">
            <input
              value={text}
              onChange={(e) => setText(e.target.value.slice(0, 4000))}
              onKeyDown={(e) => { if (e.key === "Enter") void send(); }}
              placeholder="Message…"
              aria-label="Chat message"
              className="gp-input h-11 flex-1 rounded-xl border border-[#00E5FF]/30 bg-[#07090D] px-3 text-[#F3F6FC]"
            />
            <Button onClick={() => void send()} loading={busy} disabled={!text.trim()}>Send</Button>
          </div>
        </Card>
        <p className="mt-3 text-xs text-[#9AA8C7]">
          Messages are stored by the chat service and polled every 4 seconds. Real-time delivery also happens through the gateway socket for the lobby room.
        </p>
      </div>
    </div>
  );
}
