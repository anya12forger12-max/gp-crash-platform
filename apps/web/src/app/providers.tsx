import type { ReactNode } from "react";
import { Provider, useStore } from "react-redux";
import { store } from "./store.js";
import { RealtimeProvider } from "../realtime/RealtimeProvider.js";
import { NeoCursor } from "../components/interaction/cursor.js";
import { BootSequence } from "../components/boot/boot-sequence.js";

export function AppProviders({ children }: { children: ReactNode }) {
  return (
    <Provider store={store}>
      {/* inside the store Provider so the socket can dispatch; outside the router
          so it survives navigation between the lobby and the crash screen */}
      <RealtimeProvider>
        {children}
        <NeoCursor />
        <BootSequence />
      </RealtimeProvider>
    </Provider>
  );
}

/** Re-exported so components can read state without importing the store twice. */
export { useStore };
