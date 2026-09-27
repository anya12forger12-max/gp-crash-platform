import type { Pool } from "pg";

export interface BundleRow {
  id: number;
  version: string;
  bundleUrl: string;
  checksum: string;
  minNativeVersion: string;
  mandatory: boolean;
  active: boolean;
  createdAt: string;
  activatedAt: string | null;
}

export interface RegisterBundleInput {
  version: string;
  /** filename under the CDN prefix */
  filename: string;
  checksum: string;
  minNativeVersion: string;
  mandatory: boolean;
}

export interface OtaRepository {
  list(): Promise<BundleRow[]>;
  findByVersion(version: string): Promise<BundleRow | null>;
  register(input: RegisterBundleInput & { bundleUrl: string }): Promise<BundleRow>;
  /** Activating a bundle deactivates the previous one for the same native range. */
  activate(id: number): Promise<BundleRow | null>;
  deactivate(id: number): Promise<BundleRow | null>;
}

const COLUMNS = `id, version, bundle_url AS "bundleUrl", checksum,
                 min_native_version AS "minNativeVersion", mandatory, active,
                 created_at AS "createdAt", activated_at AS "activatedAt"`;

export class PgOtaRepository implements OtaRepository {
  constructor(private readonly pool: Pool) {}

  async list(): Promise<BundleRow[]> {
    const res = await this.pool.query<BundleRow>(
      `SELECT ${COLUMNS} FROM app_bundles ORDER BY id DESC`,
    );
    return res.rows;
  }

  async findByVersion(version: string): Promise<BundleRow | null> {
    const res = await this.pool.query<BundleRow>(
      `SELECT ${COLUMNS} FROM app_bundles WHERE version = $1`,
      [version],
    );
    return res.rows[0] ?? null;
  }

  async register(input: RegisterBundleInput & { bundleUrl: string }): Promise<BundleRow> {
    const res = await this.pool.query<BundleRow>(
      `INSERT INTO app_bundles (version, bundle_url, checksum, min_native_version, mandatory, active)
       VALUES ($1, $2, $3, $4, $5, false)
       RETURNING ${COLUMNS}`,
      [input.version, input.bundleUrl, input.checksum.toLowerCase(), input.minNativeVersion, input.mandatory],
    );
    return res.rows[0]!;
  }

  async activate(id: number): Promise<BundleRow | null> {
    const current = await this.pool.query<{ min_native_version: string }>(
      `SELECT min_native_version FROM app_bundles WHERE id = $1`,
      [id],
    );
    const range = current.rows[0]?.min_native_version;
    if (!range) return null;
    // "Only one active bundle per native-version range" (APK prompt Phase 8), so
    // activating the new bundle retires the old one for the same wrapper range.
    await this.pool.query(
      `UPDATE app_bundles SET active = false
        WHERE min_native_version = $1 AND active = true AND id <> $2`,
      [range, id],
    );
    const res = await this.pool.query<BundleRow>(
      `UPDATE app_bundles SET active = true, activated_at = now() WHERE id = $1 RETURNING ${COLUMNS}`,
      [id],
    );
    return res.rows[0] ?? null;
  }

  async deactivate(id: number): Promise<BundleRow | null> {
    const res = await this.pool.query<BundleRow>(
      `UPDATE app_bundles SET active = false WHERE id = $1 RETURNING ${COLUMNS}`,
      [id],
    );
    return res.rows[0] ?? null;
  }
}
