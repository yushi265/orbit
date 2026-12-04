import type { OrbitStoreSnapshot } from "./store";

export const LEGACY_PROJECT_DISPLAY_OPERATION = "project.displayPreferences.update";

const legacySettings = {
  mode: "board",
  filterText: "",
  statusFilter: "all",
  priorityFilter: "all",
  labelFilter: "all",
  dueFilter: "upcoming",
  showCompleted: false,
  order: "title_asc",
};

/**
 * サーバー保存を廃止する前のSnapshotを再現する。Project表示設定の配列と、その保存Receiptを足す。
 * rollback互換metaは中身を検証されずに捨てられることを確かめるため、わざと不正な値にする。
 */
export function withLegacyProjectDisplay(
  snapshot: OrbitStoreSnapshot,
  owner: string,
  projectId: string,
  now: number,
): OrbitStoreSnapshot {
  const legacy = structuredClone(snapshot) as unknown as Record<string, unknown>;
  const preference = {
    id: "project-display-legacy",
    userId: owner,
    projectId,
    settings: legacySettings,
    updatedAt: now,
    __orbitRollback: { version: 1, kind: "projectDisplayPreferences" },
  };
  legacy.projectDisplayPreferences = [preference];
  (legacy.receipts as unknown[]).push({
    userId: owner,
    idempotencyKey: "legacy-display",
    requestHash: `${LEGACY_PROJECT_DISPLAY_OPERATION}\n${JSON.stringify({ projectId })}`,
    operation: LEGACY_PROJECT_DISPLAY_OPERATION,
    response: { ...preference },
    createdAt: now,
    expiresAt: now + 24 * 60 * 60 * 1000,
    __orbitRollback: { version: 1, kind: "receipts" },
  });
  return legacy as unknown as OrbitStoreSnapshot;
}
