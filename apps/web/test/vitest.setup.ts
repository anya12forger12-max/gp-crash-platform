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
