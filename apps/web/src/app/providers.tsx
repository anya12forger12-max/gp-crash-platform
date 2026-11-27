import type { ReactNode } from "react";
import { Provider, useStore } from "react-redux";
import { store } from "./store.js";
import { RealtimeProvider } from "../realtime/RealtimeProvider.js";
import { MotionProvider } from "../motion/preferences.js";
import { EnhancedCursor } from "../motion/cursor.js";
import { BootSequence } from "../components/boot/boot-sequence.js";

export function AppProviders({ children }: { children: ReactNode }) {
  return (
    <Provider store={store}>
      {/* inside the store Provider so the socket can dispatch; outside the router
          so it survives navigation between the lobby and the crash screen */}
      <RealtimeProvider>
        {/* Motion preferences are global and survive route changes. The optional
            halo cursor is only mounted when the player opts in on a desktop. */}
        <MotionProvider>
          <EnhancedCursor />
          {children}
          <BootSequence />
        </MotionProvider>
      </RealtimeProvider>
    </Provider>
  );
}

/** Re-exported so components can read state without importing the store twice. */
export { useStore };
