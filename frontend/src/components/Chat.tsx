import { useEffect, useRef, useState } from "react";
import { useGameStore } from "../lib/store";
import { useT } from "../lib/use-t";
import { send, nextReqId } from "../lib/socket";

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

  const submit = () => {
    const body = text.trim();
    if (!body) return;
    if (body.length > 280) return;
    const sent = send({ t: "chat", reqId: nextReqId("chat"), text: body });
    if (sent) setText("");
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
        <div className="chat-input-row">
          <input
            className="chat-input"
            placeholder={t("chat.placeholder")}
            value={text}
            maxLength={280}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && submit()}
          />
          <button className="chat-send" onClick={submit}>
            {t("chat.send")}
          </button>
        </div>
      </div>
    </div>
  );
}
