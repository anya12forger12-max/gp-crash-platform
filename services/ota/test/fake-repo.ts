import type { BundleRow, OtaRepository, RegisterBundleInput } from "../src/repo.js";

export class FakeOtaRepository implements OtaRepository {
  bundles: BundleRow[] = [];
  private nextId = 1;

  async list(): Promise<BundleRow[]> {
    return [...this.bundles].sort((a, b) => b.id - a.id);
  }

  async findByVersion(version: string): Promise<BundleRow | null> {
    return this.bundles?.find((b) => b.version === version) ?? null;
  }

  async register(input: RegisterBundleInput & { bundleUrl: string }): Promise<BundleRow> {
    const row: BundleRow = {
      id: this.nextId++,
      version: input.version,
      bundleUrl: input.bundleUrl,
      checksum: input.checksum,
      minNativeVersion: input.minNativeVersion,
      mandatory: input.mandatory,
      // registered inactive: nothing reaches clients until explicitly activated
      active: false,
      createdAt: new Date().toISOString(),
      activatedAt: null,
    };
    this.bundles.push(row);
    return { ...row };
  }

  async activate(id: number): Promise<BundleRow | null> {
    const row = this.bundles.find((b) => b.id === id);
    if (!row) return null;
    // one active bundle per native-version range
    for (const other of this.bundles) {
      if (other.id !== id && other.active && other.minNativeVersion === row.minNativeVersion) {
        other.active = false;
      }
    }
    row.active = true;
    row.activatedAt = new Date().toISOString();
    return { ...row };
  }

  async deactivate(id: number): Promise<BundleRow | null> {
    const row = this.bundles.find((b) => b.id === id);
    if (!row) return null;
    row.active = false;
    return { ...row };
  }
}
