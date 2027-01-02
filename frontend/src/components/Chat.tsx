import { useEffect, useRef, useState } from "react";
import { useGameStore } from "../lib/store";
import { useT } from "../lib/use-t";
import { send, nextReqId } from "../lib/socket";

const QUICK_EMOJI = ["😀", "😂", "🔥", "🚀", "💰", "👏", "😮", "🙏"];

export function Chat() {
  const chat = useGameStore((s) => s.chat);
  const { t } = useT();
  const [text, setText] = useState("");
  const listRef = useRef<HTMLDivElement>(null);
  const [stick, setStick] = useState(true);

  useEffect(() => {
    if (stick && listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  }, [chat, stick]);

  const submit = (override?: string) => {
    const body = (override ?? text).trim();
    if (!body) return;
    if (body.length > 280) return;
    const sent = send({ t: "chat", reqId: nextReqId("chat"), text: body });
    if (sent && override === undefined) setText("");
  };

  return (
    <div className="panel" style={{ flex: 1, minHeight: 160 }}>
      <div className="panel-tabs">
        <button className="panel-tab active">{t("chat.title")}</button>
      </div>
      <div className="chat-box">
        <div
          className="chat-messages"
          ref={listRef}
          onScroll={(e) => {
            const el = e.currentTarget;
            setStick(el.scrollHeight - el.scrollTop - el.clientHeight < 24);
          }}
        >
          {chat.length === 0 && (
            <div style={{ color: "var(--text-muted)", fontSize: 13, padding: 8 }}>
              {t("chat.hello")}
            </div>
          )}
          {chat.map((m) => (
            <div className="chat-msg" key={m.id}>
              <span className="who">{m.user}</span>
              {m.text}
            </div>
          ))}
        </div>
        <div style={{ display: "flex", gap: 4, padding: "6px 8px 0", flexWrap: "wrap" }}>
          {QUICK_EMOJI.map((e) => (
            <button
              key={e}
              type="button"
              className="icon-btn"
              style={{ padding: "2px 6px", fontSize: 14, lineHeight: 1 }}
              aria-label={`Send ${e}`}
              onClick={() => submit(e)}
            >
              {e}
            </button>
          ))}
        </div>
        <div className="chat-input-row">
          <input
            className="chat-input"
            placeholder={t("chat.placeholder")}
            value={text}
            maxLength={280}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && submit()}
          />
          <button className="chat-send" onClick={() => submit()}>
            {t("chat.send")}
          </button>
        </div>
      </div>
    </div>
  );
}
