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

const EMOJIS = ["😀", "🎉", "🔥", "🚀", "👏", "💰"] as const;

/**
 * Lobby/Aviator chat panel: auto-scroll unless scrolled up, a "new messages"
 * pill, 200-character limit, emoji insertion, server rate-limit feedback.
 * An empty room still renders the composer; otherwise nobody can send first.
 */
export function ChatPanel() {
  const chat = useSelector((s: RootState) => s.chat);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [emojiOpen, setEmojiOpen] = useState(false);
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

  useEffect(() => {
    const socket = realtimeSocket();
    if (!socket) return;
    const onRejected = (payload: unknown) => {
      const rejection = (payload ?? {}) as { code?: unknown };
      if (rejection.code === "RATE_LIMITED") setError("Slow down a little.");
    };
    socket.on("bet:rejected", onRejected);
    return () => { socket.off("bet:rejected", onRejected); };
  }, []);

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
    setEmojiOpen(false);
  };

  const insertEmoji = (emoji: string) => {
    setText((current) => `${current}${emoji}`.slice(0, 200));
  };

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
        className="flex min-h-16 flex-1 flex-col gap-1 overflow-y-auto p-3"
      >
        {chat.messages.length === 0 ? (
          <EmptyState icon={<MessageCircle size={28} aria-hidden />} title="No messages yet" message="Say hello to the lobby." />
        ) : (
          chat.messages.map((m) => (
            <p key={m.id} className="text-[var(--text-sm)]">
              <span className="font-semibold text-[var(--info)]"><MaskedName name={m.username} /></span>{" "}
              <span className="text-[var(--text)]">{m.text}</span>
            </p>
          ))
        )}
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
      </div>
      {error ? (
        <p role="alert" className="mx-2 mb-1 rounded-lg bg-[color-mix(in_srgb,var(--danger)_10%,transparent)] px-3 py-1 text-center text-[var(--text-xs)] text-[var(--danger)]">
          {error}
        </p>
      ) : null}
      {emojiOpen ? (
        <div className="flex flex-wrap gap-1 border-t border-[var(--border)] p-2" role="group" aria-label="Emoji picker">
          {EMOJIS.map((emoji) => (
            <button
              key={emoji}
              type="button"
              aria-label={`Insert ${emoji}`}
              className="min-h-9 min-w-9 rounded-[var(--radius-input)] border border-[var(--border)] hover:bg-[var(--surface-2)]"
              onClick={() => insertEmoji(emoji)}
            >
              {emoji}
            </button>
          ))}
        </div>
      ) : null}
      <div className="flex items-center gap-1 border-t border-[var(--border)] p-2">
        <button
          type="button"
          aria-label="Choose emoji"
          aria-expanded={emojiOpen}
          onClick={() => setEmojiOpen((open) => !open)}
          className="flex min-h-11 min-w-9 items-center justify-center rounded-[var(--radius-input)] hover:bg-[var(--surface-2)]"
        >
          😊
        </button>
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
      {/* No invented moderation contract: support is the existing reporting route. */}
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
