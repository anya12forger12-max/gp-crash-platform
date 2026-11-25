/**
 * Node 22+ exposes an experimental global `localStorage` getter (gated behind
 * `--localstorage-file`). jsdom cannot replace that getter when it populates the
 * test globals, so `localStorage` ends up `undefined` even in the `jsdom`
 * environment and storage-backed code (sessions, splash update gate) crashes.
 *
 * Install a small in-memory Web Storage implementation whenever the runtime
 * did not provide one. It follows the `Storage` interface used by the app:
 * `getItem`, `setItem`, `removeItem`, `clear`, `key` and `length`.
 */
class MemoryStorage implements Storage {
  private readonly data = new Map<string, string>();

  get length(): number {
    return this.data.size;
  }

  key(index: number): string | null {
    return [...this.data.keys()][index] ?? null;
  }

  getItem(key: string): string | null {
    return this.data.get(String(key)) ?? null;
  }

  setItem(key: string, value: string): void {
    this.data.set(String(key), String(value));
  }

  removeItem(key: string): void {
    this.data.delete(String(key));
  }

  clear(): void {
    this.data.clear();
  }
}

for (const key of ["localStorage", "sessionStorage"] as const) {
  if (!globalThis[key]) {
    Object.defineProperty(globalThis, key, {
      value: new MemoryStorage(),
      configurable: true,
      writable: true,
    });
  }
}

/**
 * jsdom has no IntersectionObserver, but framer-motion's `whileInView`
 * (used by cinematic scroll reveals) mounts an observer in a layout effect.
 * Without a harmless stand-in the effect throws and tears down the whole
 * component tree. Tests assert content, not viewport animation, so a no-op
 * observer is sufficient here.
 */
class NoopIntersectionObserver implements IntersectionObserver {
  readonly root = null;
  readonly rootMargin = "";
  readonly thresholds: ReadonlyArray<number> = [];

  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }
}

if (!globalThis.IntersectionObserver) {
  Object.defineProperty(globalThis, "IntersectionObserver", {
    value: NoopIntersectionObserver,
    configurable: true,
    writable: true,
  });
}
