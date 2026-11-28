import { useEffect, useRef, useState } from "react";
import { Input } from "@gp/ui";
import { useSelector } from "react-redux";
import { Send } from "lucide-react";
import { EmptyState, MaskedName } from "@gp/ui";
import { MessageCircle } from "lucide-react";
import type { RootState } from "../../app/store.js";
import { realtimeSocket } from "../../realtime/socket.js";
import { MotionFeedback } from "../../motion/index.js";
import { Link } from "react-router-dom";

/**
 * Lobby chat panel (spec 06 Part 3): auto-scroll unless the user scrolled up,
 * "New messages" pill, 200-char counter, disabled while rate limited is not
 * used to fake a countdown here — the server enforces the limit; the client
 * only trims and sends.
 */
export function ChatPanel() {
  // messages live in the chat slice
  const chat = useSelector((s: RootState) => s.chat);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const [stuckUp, setStuckUp] = useState(false);
  const [newCount, setNewCount] = useState(0);
  const prevCount = useRef(0);

  useEffect(() => {
    if (chat.messages.length > prevCount.current && stuckUp) {
      setNewCount(chat.messages.length - prevCount.current);
    }
    prevCount.current = chat.messages.length;
    if (!stuckUp && listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  }, [chat.messages, stuckUp]);

  const send = () => {
    const msg = text.trim().slice(0, 200);
    if (!msg) return;
    const socket = realtimeSocket();
    if (!socket || !socket.connected) {
      setError("You are offline — your message could not be sent.");
      return;
    }
    socket.emit("chat:send", { message: msg });
    setText("");
    setError(null);
  };

  if (chat.messages.length === 0) {
    return (
      <EmptyState icon={<MessageCircle size={28} aria-hidden />} title="No messages yet" message="Say hello to the lobby." />
    );
  }

  return (
    <div className="flex max-h-64 flex-col">
      <div
        ref={listRef}
        onScroll={() => {
          const el = listRef.current;
          if (!el) return;
          const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
          setStuckUp(!atBottom);
          if (atBottom) setNewCount(0);
        }}
        className="flex flex-1 flex-col gap-1 overflow-y-auto p-3"
      >
        {chat.messages.map((m) => (
          <p key={m.id} className="text-[var(--text-sm)]">
            <span className="font-semibold text-[var(--info)]"><MaskedName name={m.username} /></span>{" "}
            <span className="text-[var(--text)]">{m.text}</span>
          </p>
        ))}
        {newCount > 0 ? (
          <MotionFeedback state={newCount} className="sticky bottom-0 mx-auto w-fit">
            <button
              type="button"
              onClick={() => { setNewCount(0); setStuckUp(false); if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight; }}
              className="rounded-full bg-[var(--primary)] px-3 py-1 text-[var(--text-xs)] font-bold text-white"
            >
              {newCount} new
            </button>
          </MotionFeedback>
        ) : null}
        {error ? (
          <p role="alert" className="sticky bottom-0 mx-auto w-full rounded-lg bg-[color-mix(in_srgb,var(--danger)_10%,transparent)] px-3 py-1 text-center text-[var(--text-xs)] text-[var(--danger)]">
            {error}
          </p>
        ) : null}
      </div>
      <div className="flex items-center gap-2 border-t border-[var(--border)] p-2">
        <Input
          value={text}
          onChange={(e) => setText(e.target.value.slice(0, 200))}
          onKeyDown={(e) => { if (e.key === "Enter") send(); }}
          placeholder="Message…"
          aria-label="Chat message"
          className="flex-1"
        />
        <span className="text-[var(--text-xs)] text-[var(--text-muted)]">{text.length}/200</span>
        <button
          type="button"
          aria-label="Send"
          disabled={!text.trim()}
          onClick={send}
          className="flex min-h-11 min-w-11 items-center justify-center rounded-[var(--radius-input)] bg-[var(--primary)] text-white disabled:opacity-50"
        >
          <Send size={18} />
        </button>
      </div>
      {/*
        There is no client-side moderation contract (no report/mute event or
        endpoint). This is only a route to the existing support form: it does
        not alter chat state, claim enforcement, or add a per-message control.
      */}
      <div className="flex items-center justify-between gap-2 border-t border-[var(--border)] px-3 py-1">
        <span className="text-[var(--text-xs)] text-[var(--text-muted)]">Concerned about a message?</span>
        <Link
          to="/support"
          className="inline-flex min-h-[var(--tap-min)] items-center px-1 text-[var(--text-xs)] font-semibold text-[var(--info)] hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
        >
          Contact support
        </Link>
      </div>
    </div>
  );
}
