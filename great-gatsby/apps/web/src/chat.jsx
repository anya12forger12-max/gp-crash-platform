import { createContext, useContext, useState, useEffect } from "react";

const ChatContext = createContext(null);

export function useChat() {
  const context = useContext(ChatContext);
  if (!context) {
    throw new Error("useChat must be used within a ChatProvider");
  }
  return context;
}

export function ChatProvider({ children }) {
  const [messages, setMessages] = useState([]);
  const [connected, setConnected] = useState(false);
  let socket = null;

  const joinRoom = (room) => {
    if (!socket) return;
    socket.emit("join:room", { room }, (res) => {
      console.log("join response:", res);
    });
  };

  const sendMessage = (room, content) => {
    if (!socket) return;
    socket.emit("chat:message", { room, content }, (res) => {
      console.log("send response:", res);
    });
  };

  const leaveRoom = (room) => {
    if (!socket) return;
    socket.emit("leave:room", { room }, (res) => {
      console.log("leave response:", res);
    });
  };

  useEffect(() => {
    const token = localStorage.getItem("gg_token");
    if (!token) return;

    socket = io("http://localhost:3008", {
      auth: { token },
    });

    socket.on("connect", () => setConnected(true));
    socket.on("disconnect", () => setConnected(false));

    socket.on("chat:message", (message) => {
      setMessages((prev) => [...prev, message]);
    });

    socket.on("user:joined", (data) => {
      console.log("user joined:", data);
    });

    socket.on("user:left", (data) => {
      console.log("user left:", data);
    });

    return () => {
      socket.disconnect();
    };
  }, []);

  return (
    <ChatContext.Provider value={{ messages, connected, joinRoom, sendMessage, leaveRoom }}>
      {children}
    </ChatContext.Provider>
  );
}

import { io } from "socket.io-client";
