import { useChat } from "../chat";

export default function ChatScreen({ onClose }) {
  const { messages, connected, joinRoom, sendMessage, leaveRoom } = useChat();
  const [room, setRoom] = useState("");
  const [message, setMessage] = useState("");

  return (
    <div className="fixed inset-0 z-[60] bg-black/90 backdrop-blur-sm flex flex-col">
      <div className="bg-gatsby-black border-b border-gatsby-gold px-6 py-4 flex justify-between items-center">
        <button
          onClick={() => {
            if (room) leaveRoom(room);
            onClose();
          }}
          className="text-gatsby-gold hover:text-white font-medium"
        >
          ← Close Chat
        </button>
        <h1 className="font-artdeco font-bold text-xl text-gatsby-gold">Lobby Chat</h1>
        <div className={`w-2 h-2 rounded-full ${connected ? "bg-green-400" : "bg-red-500"}`} />
      </div>

      <div className="flex-1 overflow-y-auto p-6 space-y-4">
        {messages.length === 0 && (
          <p className="text-gatsby-cream/50 text-center italic">No messages yet. Start the conversation!</p>
        )}
        {messages.map((msg) => (
          <div key={msg.id} className="flex gap-3">
            <div className="w-8 h-8 rounded-full bg-gatsby-gold flex items-center justify-center text-xs font-bold text-black">
              {msg.username.charAt(0).toUpperCase()}
            </div>
            <div className="flex-1">
              <div className="flex justify-between items-start">
                <span className="text-xs font-bold text-gatsby-gold">{msg.username}</span>
                <span className="text-xs text-gatsby-cream/50">{new Date(msg.createdAt).toLocaleTimeString()}</span>
              </div>
              <p className="text-gatsby-cream mt-1">{msg.content}</p>
            </div>
          </div>
        ))}
      </div>

      <div className="bg-gatsby-black/50 border-t border-gatsby-gold/20 px-6 py-4">
        <div className="flex gap-3">
          <select
            value={room}
            onChange={(e) => setRoom(e.target.value)}
            className="flex-1 bg-white/10 border border-gatsby-gold/30 rounded px-4 py-2 text-white focus:outline-none focus:ring-2 focus:ring-gatsby-gold"
          >
            <option value="">Select a room</option>
            <option value="lobby">Lobby</option>
            <option value="crash-room">Crash Room</option>
            <option value="roulette-room">Roulette Room</option>
            <option value="slot-room">Slot Room</option>
          </select>
          <input
            type="text"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder="Type a message..."
            className="flex-1 bg-white/10 border border-gatsby-gold/30 rounded px-4 py-2 text-white focus:outline-none focus:ring-2 focus:ring-gatsby-gold"
            disabled={!room}
          />
          <button
            onClick={() => {
              if (!room) {
                joinRoom("lobby");
                setRoom("lobby");
              }
              if (message.trim()) {
                sendMessage(room, message);
                setMessage("");
              }
            }}
            disabled={!room || !message.trim()}
            className="bg-gatsby-gold text-black font-bold px-6 py-2 rounded hover:bg-white/90 transition-colors disabled:opacity-50"
          >
            Send
          </button>
        </div>
      </div>
    </div>
  );
}
