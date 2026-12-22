/**
 * Multi-account cluster detection.
 *
 * OPENCODE_APP_SECURITY_AND_P2P_HUBS_PROMPT.md §1C: track the users linked to a
 * hardware fingerprint and, when more than two are linked, flag them all as a
 * multi-account cluster. OPENCODE_FINANCIAL_INFRASTRUCTURE_PROMPT.md §D rule 3
 * states the same threshold for a deviceId / IP subnet / canvas hash:
 * "linked to > 2 active accounts".
 *
 * A family or shared household phone with two accounts is therefore *not* a
 * cluster; three or more is. Kept separate from the bootstrap so the rule is unit
 * tested rather than only exercised through the event bus.
 */

/** Flag when the linked-account count exceeds this (i.e. 3+ accounts). */
export const MULTI_ACCOUNT_CLUSTER_THRESHOLD = 2;

export type ClusterFlagType = "shared_device";

export interface ClusterRepo {
  createFlag(input: { id: string; userId: string; type: string; details: Record<string, unknown> }): Promise<unknown>;
}

export interface ClusterScanResult {
  /** False when the linked count is at or below the threshold. */
  clustered: boolean;
  userIds: string[];
  /** Accounts actually flagged (every linked account, per §1C). */
  flagged: string[];
  reason?: string;
}

export interface MultiAccountClusterDeps {
  repo: ClusterRepo;
  /** Resolves the distinct user ids that have used this device/fingerprint. */
  usersForDevice: (deviceId: string) => Promise<string[]>;
  newId: () => string;
  flagType?: ClusterFlagType;
  /** Defaults to MULTI_ACCOUNT_CLUSTER_THRESHOLD; injectable for tests. */
  threshold?: number;
  log?: (message: string) => void;
}

export async function detectMultiAccountCluster(
  deviceId: string | null | undefined,
  deps: MultiAccountClusterDeps,
): Promise<ClusterScanResult> {
  if (!deviceId) return { clustered: false, userIds: [], flagged: [] };

  const threshold = deps.threshold ?? MULTI_ACCOUNT_CLUSTER_THRESHOLD;
  const userIds = await deps.usersForDevice(deviceId);
  if (userIds.length <= threshold) {
    return { clustered: false, userIds, flagged: [] };
  }

  const details = { deviceId, users: userIds, count: userIds.length, threshold };
  // Flag every linked account, not just the one whose event triggered the scan:
  // compliance needs the whole cluster, and a user flagged only when they happen
  // to log in next would leave the rest of the cluster unflagged.
  for (const userId of userIds) {
    await deps.repo.createFlag({ id: deps.newId(), userId, type: deps.flagType ?? "shared_device", details });
  }
  const reason =
    `multi-account cluster: ${userIds.length} users on device ${deviceId} (> ${threshold}) ` +
    `— flagged ${userIds.length} accounts`;
  deps.log?.(reason);
  return { clustered: true, userIds, flagged: [...userIds], reason };
}
