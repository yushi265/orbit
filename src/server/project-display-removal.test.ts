import { beforeEach, describe, expect, it } from "vitest";
import { bootstrap, updateProject } from "./api";
import {
  LEGACY_PROJECT_DISPLAY_OPERATION,
  withLegacyProjectDisplay,
} from "./legacy-project-display.test-fixtures";
import { OrbitStore, resetOrbitStores } from "./store";
import { decodeStoreSnapshot, encodeStoreSnapshot } from "./store-snapshot-compat";

const OWNER = "owner";
const NOW = 1_700_000_000_000;

async function body<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

function legacySnapshot() {
  const store = new OrbitStore(() => NOW);
  store.ensureOwner(OWNER, "owner@example.com");
  const project = store.createProject(OWNER, { idempotencyKey: "project", name: "Project" });
  return {
    project,
    snapshot: withLegacyProjectDisplay(store.toSnapshot(), OWNER, project.id, NOW),
  };
}

describe("Project表示設定のサーバー保存廃止: HTTP", () => {
  beforeEach(() => resetOrbitStores());

  it("[契約] displayPreferencesを送るPATCHは400になり、Projectは変わらない", async () => {
    const initial = await bootstrap(new Request("http://orbit.local/api/v1/bootstrap"));
    const project = (await body<{ projects: Array<{ id: string; updatedAt: number }> }>(initial))
      .projects[0];
    const response = await updateProject(
      new Request(`http://orbit.local/api/v1/projects/${project.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json", "X-Requested-With": "XMLHttpRequest" },
        body: JSON.stringify({
          idempotencyKey: "removed-display",
          displayPreferences: { mode: "board" },
        }),
      }),
      project.id,
    );
    expect(response.status).toBe(400);

    const reloaded = await bootstrap(new Request("http://orbit.local/api/v1/bootstrap"));
    const after = (await body<{ projects: Array<{ id: string; updatedAt: number }> }>(reloaded))
      .projects[0];
    expect(after).toEqual(project);
  });

  it("[契約] BootstrapにprojectDisplayPreferencesを含めない", async () => {
    const response = await bootstrap(new Request("http://orbit.local/api/v1/bootstrap"));
    expect(Object.hasOwn(await body<object>(response), "projectDisplayPreferences")).toBe(false);
  });
});

describe("Project表示設定のサーバー保存廃止: Snapshot", () => {
  it("[レイヤー内結合] 旧Snapshotの表示設定と専用Receiptは読込時に捨て、保存しない", () => {
    const { project, snapshot } = legacySnapshot();
    const store = OrbitStore.fromSnapshot(snapshot, () => NOW, OWNER);

    expect(store.projects.get(project.id)).toEqual(project);
    const saved = store.toSnapshot() as unknown as Record<string, unknown>;
    expect(Object.hasOwn(saved, "projectDisplayPreferences")).toBe(false);
    expect(
      store.toSnapshot().receipts.some((r) => r.operation === LEGACY_PROJECT_DISPLAY_OPERATION),
    ).toBe(false);
    expect(store.toSnapshot().receipts.some((r) => r.idempotencyKey === "project")).toBe(true);
  });

  it("[レイヤー内結合] D1 codecは旧表示設定の互換metaを検証せず捨て、他のデータは保つ", () => {
    const { project, snapshot } = legacySnapshot();
    const decoded = decodeStoreSnapshot(snapshot) as Record<string, unknown>;

    expect(Object.hasOwn(decoded, "projectDisplayPreferences")).toBe(false);
    const receipts = decoded.receipts as Array<{ operation: string }>;
    expect(receipts.some((r) => r.operation === LEGACY_PROJECT_DISPLAY_OPERATION)).toBe(false);
    const store = OrbitStore.fromSnapshot(decoded, () => NOW, OWNER);
    expect(store.projects.get(project.id)).toEqual(project);

    const encoded = encodeStoreSnapshot(store.toSnapshot()) as Record<string, unknown>;
    expect(Object.hasOwn(encoded, "projectDisplayPreferences")).toBe(false);
  });
});
