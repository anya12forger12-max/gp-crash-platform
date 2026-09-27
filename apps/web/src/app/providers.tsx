import type { ReactNode } from "react";
import { Provider, useStore } from "react-redux";
import { store } from "./store.js";

export function AppProviders({ children }: { children: ReactNode }) {
  return <Provider store={store}>{children}</Provider>;
}

/** Re-exported so components can read state without importing the store twice. */
export { useStore };
