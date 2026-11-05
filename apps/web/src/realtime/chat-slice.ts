import { createSlice, type PayloadAction } from "@reduxjs/toolkit";

/**
 * Lobby chat. Spec: chat:send / chat:message, capped at 100, masked usernames,
 * rate limit is server-enforced (UI shows a short cooldown hint).
 */
export interface ChatMessage {
  id: string;
  username: string;
  text: string;
  at: number;
  vipTier?: string;
}

interface ChatState {
  messages: ChatMessage[];
  lastSentAt: number | null;
  rateLimitedUntil: number | null;
}

const MAX = 100;
const initialState: ChatState = { messages: [], lastSentAt: null, rateLimitedUntil: null };

const slice = createSlice({
  name: "chat",
  initialState,
  reducers: {
    replaced(state, action: PayloadAction<ChatMessage[]>) {
      const rows = [...action.payload].sort((a, b) => a.at - b.at);
      state.messages = rows.length > MAX ? rows.slice(rows.length - MAX) : rows;
    },
    message(state, action: PayloadAction<ChatMessage>) {
      const next = [...state.messages, action.payload];
      state.messages = next.length > MAX ? next.slice(next.length - MAX) : next;
    },
    sent(state) {
      state.lastSentAt = Date.now();
    },
    rateLimited(state, action: PayloadAction<number>) {
      state.rateLimitedUntil = action.payload;
    },
    cleared(state) {
      state.messages = [];
      state.lastSentAt = null;
      state.rateLimitedUntil = null;
    },
  },
});

export const { replaced, message, sent, rateLimited, cleared } = slice.actions;
export const chatReducer = slice.reducer;
export type { ChatState };
