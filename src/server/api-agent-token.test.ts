import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import type { D1Database } from "@cloudflare/workers-types";
import { beforeEach, describe, expect, it, vi } from "vitest";

const OWNER_CLIENT_ID = "bot-client.access";
const AGENT_CLIENT_ID = "agent-client.access";

const fixture = vi.hoisted(() => ({
  persist: null as null | (() => Promise<void>),
  payload: {} as Record<string, unknown>,
}));

vi.mock("jose", () => ({
  createRemoteJWKSet: vi.fn(() => ({ mocked: true })),
  jwtVerify: vi.fn(async () => ({ payload: fixture.payload })),
}));

vi.mock("cloudflare:workers", () => {
  const row = {
    id: "owner-1",
    name: "Owner",
    email: "owner@example.com",
    avatar_url: null,
    created_at: 1_700_000_000_000,
  };
  const statement = {
    bind: () => statement,
    first: async () => row,
    all: async () => ({ results: [row] }),
    raw: async () => [[row.id, row.name, row.email, null, row.created_at]],
  };
  return {
    env: {
      APP_ENV: "production",
      OWNER_USER_ID: "owner-1",
      OWNER_EMAIL: "owner@example.com",
      ACCESS_TEAM_DOMAIN: "orbit-team",
      ACCESS_AUD: "orbit-audience",
      ACCESS_SERVICE_TOKEN_CLIENT_ID: "bot-client.access",
      ACCESS_AGENT_SERVICE_TOKEN_CLIENT_ID: "agent-client.access",
      DB: { prepare: () => statement } as unknown as D1Database,
    },
  };
});

vi.mock("./store-session", async () => {
  const { getOrbitStore } = await import("./store");
  return {
    openStoreSession: vi.fn(async (userId: string, email: string) => {
      const store = getOrbitStore(userId);
      store.ensureOwner(userId, email);
      return { store, persist: fixture.persist!, needsInitialPersist: false };
    }),
  };
});

import * as api from "./api";
import { getOrbitStore, resetOrbitStores } from "./store";
import { openStoreSession } from "./store-session";

type Credential = "agent" | "owner" | "browser";

const PAYLOADS: Record<Credential, Record<string, unknown>> = {
  agent: { type: "app", common_name: AGENT_CLIENT_ID, sub: "" },
  owner: { type: "app", common_name: OWNER_CLIENT_ID, sub: "" },
  browser: { email: "owner@example.com", sub: "user-1" },
};

const BASE = "https://orbit.example";

function call(
  credential: Credential,
  path: string,
  options: {
    method?: string;
    body?: unknown;
    rawBody?: string;
    agent?: string | null;
    requestedWith?: boolean;
    idempotencyKey?: string;
  } = {},
): Request {
  fixture.payload = PAYLOADS[credential];
  const method = options.method ?? "GET";
  const headers: Record<string, string> = { "Cf-Access-Jwt-Assertion": "jwt" };
  if (method !== "GET") {
    headers["content-type"] = "application/json";
    if (options.requestedWith !== false) headers["X-Requested-With"] = "XMLHttpRequest";
  }
  const agent = options.agent === undefined ? "hermes" : options.agent;
  if (agent !== null) headers["X-Orbit-Agent"] = agent;
  if (options.idempotencyKey) headers["Idempotency-Key"] = options.idempotencyKey;
  return new Request(`${BASE}${path}`, {
    method,
    headers,
    ...(method === "GET" ? {} : { body: options.rawBody ?? JSON.stringify(options.body ?? {}) }),
  });
}

async function body<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

function store() {
  return getOrbitStore("owner-1");
}

function snapshotJson(): string {
  return JSON.stringify(store().toSnapshot());
}

type IssueBody = {
  issue: {
    id: string;
    version: number;
    projectId: string | null;
    dueAt: number | null;
    labelIds: string[];
    statusId: string;
    cycleId: string | null;
    deletedAt: number | null;
    title: string;
  };
};
type ActivityBody = {
  activity: Array<{
    action: string;
    actorType: string;
    actorCredential?: string;
    claimedAgent?: string;
  }>;
};

async function ownerIssue(title = "既存Issue", key = `owner-${title}`) {
  const response = await api.createIssue(
    call("owner", "/api/v1/issues", { method: "POST", body: { idempotencyKey: key, title } }),
  );
  expect(response.status).toBe(201);
  return (await body<IssueBody>(response)).issue;
}

function workflowState(category: string) {
  return store()
    .ownedWorkflowStates("owner-1")
    .find((state) => state.category === category)!;
}

function agentActivities(issueId: string) {
  return store().activities.filter((event) => event.entityId === issueId);
}

beforeEach(() => {
  resetOrbitStores();
  fixture.persist = vi.fn(async () => undefined);
  vi.mocked(openStoreSession).mockClear();
});

describe("エージェント用トークンの読み取り（AC-4）", () => {
  it("[代表値] GET 13本は全権トークンと同じstatus・bodyを返し、X-Orbit-Agentなしでも通る", async () => {
    const issue = await ownerIssue();
    const gets: Array<[string, (request: Request) => Promise<Response>, string]> = [
      ["bootstrap", api.bootstrap, "/api/v1/bootstrap"],
      ["listIssues", api.listIssues, "/api/v1/issues"],
      ["getIssue", (r) => api.getIssue(r, issue.id), `/api/v1/issues/${issue.id}`],
      ["listProjects", api.listProjects, "/api/v1/projects"],
      ["listLabels", api.listLabels, "/api/v1/labels"],
      ["listCycles", api.listCycles, "/api/v1/cycles"],
      ["listViews", api.listViews, "/api/v1/views"],
      ["listWorkflowStates", api.listWorkflowStates, "/api/v1/workflow-states"],
      ["searchIssues", api.searchIssues, "/api/v1/search?q=%E6%97%A2%E5%AD%98"],
      ["listRecent", api.listRecent, "/api/v1/recent"],
      ["listNotifications", api.listNotifications, "/api/v1/notifications"],
      ["currentBackgroundRun", api.currentBackgroundRun, "/api/v1/background-runs/current"],
      [
        "getBackgroundRun",
        (r) => api.getBackgroundRun(r, "run_missing"),
        "/api/v1/background-runs/run_missing",
      ],
    ];
    const withoutRequestId = (value: unknown) =>
      JSON.parse(JSON.stringify(value), (key, item) => (key === "requestId" ? undefined : item));
    for (const [name, handler, path] of gets) {
      const ownerResponse = await handler(call("owner", path, { agent: null }));
      const agentResponse = await handler(call("agent", path, { agent: null }));
      expect(agentResponse.status, name).toBe(ownerResponse.status);
      expect(withoutRequestId(await agentResponse.json()), name).toEqual(
        withoutRequestId(await ownerResponse.json()),
      );
    }
  });
});

describe("エージェント用トークンで許可する更新系（AC-5）", () => {
  it("[代表値] dueAtなし・ProjectなしのTODOを作るとInboxに201で作られ保存される", async () => {
    const response = await api.createIssue(
      call("agent", "/api/v1/issues", {
        method: "POST",
        body: { idempotencyKey: "agent-todo", title: "牛乳を買う" },
      }),
    );
    expect(response.status).toBe(201);
    const { issue } = await body<IssueBody>(response);
    expect(issue).toMatchObject({ title: "牛乳を買う", projectId: null, dueAt: null });
    expect(fixture.persist).toHaveBeenCalledTimes(1);
  });

  it("[代表値] dueAtと既存Labelつきのタスクを作ると両方付く", async () => {
    const label = store().createLabel("owner-1", {
      idempotencyKey: "label-1",
      name: "家事",
      color: "#ff0000",
    });
    const dueAt = Date.UTC(2026, 11, 1);
    const response = await api.createIssue(
      call("agent", "/api/v1/issues", {
        method: "POST",
        body: { idempotencyKey: "agent-task", title: "書類を出す", dueAt, labelIds: [label.id] },
      }),
    );
    expect(response.status).toBe(201);
    expect((await body<IssueBody>(response)).issue).toMatchObject({
      dueAt,
      labelIds: [label.id],
    });
  });

  it("[代表値] 存在しないLabelを指定した作成は全権トークンと同じ404", async () => {
    const make = (credential: Credential) =>
      api.createIssue(
        call(credential, "/api/v1/issues", {
          method: "POST",
          body: { idempotencyKey: `missing-label-${credential}`, title: "x", labelIds: ["nope"] },
        }),
      );
    const owner = await make("owner");
    const agent = await make("agent");
    expect(agent.status).toBe(404);
    expect(agent.status).toBe(owner.status);
  });

  it("[代表値] PATCHで完了・Project・Cycle・親・本文・優先度・見積・期限・Labelをまとめて変えられる", async () => {
    const issue = await ownerIssue("変更対象");
    const parent = await ownerIssue("親");
    const project = store().createProject("owner-1", { idempotencyKey: "project-1", name: "家" });
    await api.bootstrap(call("owner", "/api/v1/bootstrap", { agent: null }));
    const cycle = store().listCycles("owner-1")[0];
    const label = store().createLabel("owner-1", {
      idempotencyKey: "label-2",
      name: "買い物",
      color: "#00ff00",
    });
    const done = workflowState("completed");
    const dueAt = Date.UTC(2026, 11, 2);
    const response = await api.updateIssue(
      call("agent", `/api/v1/issues/${issue.id}`, {
        method: "PATCH",
        body: {
          idempotencyKey: "agent-update",
          version: issue.version,
          patch: {
            statusId: done.id,
            projectId: project.id,
            cycleId: cycle.id,
            parentId: parent.id,
            title: "変更後",
            descriptionJson: {
              type: "doc",
              content: [{ type: "paragraph", content: [{ type: "text", text: "本文" }] }],
            },
            priority: "high",
            estimate: 3,
            dueAt,
            labelIds: [label.id],
          },
        },
      }),
      issue.id,
    );
    expect(response.status).toBe(200);
    expect((await body<IssueBody>(response)).issue).toMatchObject({
      statusId: done.id,
      projectId: project.id,
      cycleId: cycle.id,
      parentId: parent.id,
      title: "変更後",
      description: "本文",
      priority: "high",
      estimate: 3,
      dueAt,
      labelIds: [label.id],
    });
  });

  it("[代表値] 古いversionのPATCHは409でActivityを残さない", async () => {
    const issue = await ownerIssue("競合");
    const before = agentActivities(issue.id).length;
    const response = await api.updateIssue(
      call("agent", `/api/v1/issues/${issue.id}`, {
        method: "PATCH",
        body: { idempotencyKey: "agent-stale", version: issue.version + 5, patch: { title: "y" } },
      }),
      issue.id,
    );
    expect(response.status).toBe(409);
    expect((await body<{ error: { code: string } }>(response)).error.code).toBe(
      "ISSUE_VERSION_CONFLICT",
    );
    expect(agentActivities(issue.id)).toHaveLength(before);
  });

  it("[代表値] メモを追加すると201でNoteが作られる", async () => {
    const issue = await ownerIssue("メモ対象");
    const response = await api.createIssueNote(
      call("agent", `/api/v1/issues/${issue.id}/notes`, {
        method: "POST",
        body: { idempotencyKey: "agent-note", body: "電話済み" },
      }),
      issue.id,
    );
    expect(response.status).toBe(201);
    expect((await body<{ note: { body: string } }>(response)).note.body).toBe("電話済み");
  });

  it("[代表値] Run実行中の作成は全権トークンと同じ423", async () => {
    await ownerIssue("seed");
    store().startRun("owner-1", { kind: "maintenance", idempotencyKey: "agent-lock-run" });
    const response = await api.createIssue(
      call("agent", "/api/v1/issues", {
        method: "POST",
        body: { idempotencyKey: "agent-locked", title: "x" },
      }),
    );
    expect(response.status).toBe(423);
  });
});

type Denied = {
  name: string;
  file: string;
  method: string;
  run: (request: Request) => Promise<Response>;
  path: string;
};

const ISSUE = "issue_x";
const DENIED: Denied[] = [
  ...(["archive", "restore", "trash", "bogus"] as const).map((action) => ({
    name: `postIssueAction?action=${action}`,
    file: "issues/$issueId.ts",
    method: "POST",
    run: (r: Request) => api.postIssueAction(r, ISSUE),
    path: `/api/v1/issues/${ISSUE}?action=${action}`,
  })),
  {
    name: "updateIssueNote",
    file: "issues/$issueId/notes/$noteId.ts",
    method: "PATCH",
    run: (r) => api.updateIssueNote(r, ISSUE, "note_x"),
    path: `/api/v1/issues/${ISSUE}/notes/note_x`,
  },
  {
    name: "deleteIssueNote",
    file: "issues/$issueId/notes/$noteId.ts",
    method: "DELETE",
    run: (r) => api.deleteIssueNote(r, ISSUE, "note_x"),
    path: `/api/v1/issues/${ISSUE}/notes/note_x`,
  },
  {
    name: "createIssueRelation",
    file: "issues/$issueId/relations.ts",
    method: "POST",
    run: (r) => api.createIssueRelation(r, ISSUE),
    path: `/api/v1/issues/${ISSUE}/relations`,
  },
  {
    name: "deleteIssueRelation",
    file: "issues/$issueId/relations/$relationId.ts",
    method: "DELETE",
    run: (r) => api.deleteIssueRelation(r, ISSUE, "relation_x"),
    path: `/api/v1/issues/${ISSUE}/relations/relation_x`,
  },
  {
    name: "bulkUpdateIssues",
    file: "issues/bulk.ts",
    method: "POST",
    run: api.bulkUpdateIssues,
    path: "/api/v1/issues/bulk",
  },
  {
    name: "reorderIssue",
    file: "issues/reorder.ts",
    method: "POST",
    run: api.reorderIssue,
    path: "/api/v1/issues/reorder",
  },
  {
    name: "createProject",
    file: "projects/index.ts",
    method: "POST",
    run: api.createProject,
    path: "/api/v1/projects",
  },
  {
    name: "updateProject",
    file: "projects/$projectId.ts",
    method: "PATCH",
    run: (r) => api.updateProject(r, "project_x"),
    path: "/api/v1/projects/project_x",
  },
  ...(["archive", "restore", "delete"] as const).map((action) => ({
    name: `postProjectAction?action=${action}`,
    file: "projects/$projectId.ts",
    method: "POST",
    run: (r: Request) => api.postProjectAction(r, "project_x"),
    path: `/api/v1/projects/project_x?action=${action}`,
  })),
  {
    name: "reorderProject",
    file: "projects/reorder.ts",
    method: "POST",
    run: api.reorderProject,
    path: "/api/v1/projects/reorder",
  },
  {
    name: "createLabel",
    file: "labels/index.ts",
    method: "POST",
    run: api.createLabel,
    path: "/api/v1/labels",
  },
  {
    name: "updateLabel",
    file: "labels/$labelId.ts",
    method: "PATCH",
    run: (r) => api.updateLabel(r, "label_x"),
    path: "/api/v1/labels/label_x",
  },
  {
    name: "deleteLabel",
    file: "labels/$labelId.ts",
    method: "DELETE",
    run: (r) => api.deleteLabel(r, "label_x"),
    path: "/api/v1/labels/label_x",
  },
  {
    name: "updateCycleMetadata",
    file: "cycles/$cycleId.ts",
    method: "PATCH",
    run: (r) => api.updateCycleMetadata(r, "cycle_x"),
    path: "/api/v1/cycles/cycle_x",
  },
  {
    name: "closeCycle",
    file: "cycles/$cycleId.ts",
    method: "POST",
    run: (r) => api.closeCycle(r, "cycle_x"),
    path: "/api/v1/cycles/cycle_x",
  },
  {
    name: "updateCycleSchedule",
    file: "cycles/$cycleId/schedule.ts",
    method: "PATCH",
    run: (r) => api.updateCycleSchedule(r, "cycle_x"),
    path: "/api/v1/cycles/cycle_x/schedule",
  },
  {
    name: "startCycle",
    file: "cycles/$cycleId/start.ts",
    method: "POST",
    run: (r) => api.startCycle(r, "cycle_x"),
    path: "/api/v1/cycles/cycle_x/start",
  },
  {
    name: "updateCycleSettings",
    file: "cycle-settings.ts",
    method: "PATCH",
    run: api.updateCycleSettings,
    path: "/api/v1/cycle-settings",
  },
  {
    name: "createView",
    file: "views/index.ts",
    method: "POST",
    run: api.createView,
    path: "/api/v1/views",
  },
  {
    name: "updateView",
    file: "views/$viewId.ts",
    method: "PATCH",
    run: (r) => api.updateView(r, "view_x"),
    path: "/api/v1/views/view_x",
  },
  {
    name: "deleteView",
    file: "views/$viewId.ts",
    method: "DELETE",
    run: (r) => api.deleteView(r, "view_x"),
    path: "/api/v1/views/view_x",
  },
  {
    name: "createWorkflowState",
    file: "workflow-states/index.ts",
    method: "POST",
    run: api.createWorkflowState,
    path: "/api/v1/workflow-states",
  },
  {
    name: "updateWorkflowState",
    file: "workflow-states/$workflowStateId.ts",
    method: "PATCH",
    run: (r) => api.updateWorkflowState(r, "state_x"),
    path: "/api/v1/workflow-states/state_x",
  },
  {
    name: "deleteWorkflowState",
    file: "workflow-states/$workflowStateId.ts",
    method: "DELETE",
    run: (r) => api.deleteWorkflowState(r, "state_x"),
    path: "/api/v1/workflow-states/state_x",
  },
  {
    name: "recordRecentIssueView",
    file: "recent-issue-views.ts",
    method: "POST",
    run: api.recordRecentIssueView,
    path: "/api/v1/recent-issue-views",
  },
  {
    name: "recordRecentSearch",
    file: "recent-searches.ts",
    method: "POST",
    run: api.recordRecentSearch,
    path: "/api/v1/recent-searches",
  },
  {
    name: "markNotification",
    file: "notifications/$notificationId.ts",
    method: "PATCH",
    run: (r) => api.markNotification(r, "notification_x"),
    path: "/api/v1/notifications/notification_x",
  },
  {
    name: "updatePreferences",
    file: "preferences.ts",
    method: "PATCH",
    run: api.updatePreferences,
    path: "/api/v1/preferences",
  },
  {
    name: "startBackgroundRun",
    file: "background-runs/index.ts",
    method: "POST",
    run: api.startBackgroundRun,
    path: "/api/v1/background-runs",
  },
  {
    name: "continueBackgroundRun",
    file: "background-runs/$runId/continue.ts",
    method: "POST",
    run: (r) => api.continueBackgroundRun(r, "run_x"),
    path: "/api/v1/background-runs/run_x/continue",
  },
  {
    name: "resumeBackgroundRun",
    file: "background-runs/$runId/resume.ts",
    method: "POST",
    run: (r) => api.resumeBackgroundRun(r, "run_x"),
    path: "/api/v1/background-runs/run_x/resume",
  },
];

const ALLOWED = [
  { file: "issues/index.ts", method: "POST" },
  { file: "issues/$issueId.ts", method: "PATCH" },
  { file: "issues/$issueId/notes.ts", method: "POST" },
];

function routeMutations(): string[] {
  const root = join(process.cwd(), "src/routes/api/v1");
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith(".ts")) files.push(path);
    }
  };
  walk(root);
  const result = new Set<string>();
  for (const path of files) {
    const source = readFileSync(path, "utf8");
    for (const match of source.matchAll(
      /\b(GET|HEAD|OPTIONS|POST|PATCH|PUT|DELETE):\s*(?:async\s*)?\(/g,
    )) {
      if (["GET", "HEAD", "OPTIONS"].includes(match[1])) continue;
      result.add(`${match[1]} ${relative(root, path)}`);
    }
  }
  return [...result].sort();
}

describe("エージェント用トークンで拒否する更新系（AC-6）", () => {
  it("[デシジョンテーブル] 許可3本以外の更新系はすべて403 FORBIDDENで、Store・Body・Idempotency-Keyに触れない", async () => {
    await ownerIssue("seed");
    for (const denied of DENIED) {
      vi.mocked(fixture.persist!).mockClear();
      vi.mocked(openStoreSession).mockClear();
      const before = snapshotJson();
      const response = await denied.run(
        call("agent", denied.path, {
          method: denied.method,
          body: { idempotencyKey: `deny-${denied.name}` },
          idempotencyKey: `deny-header-${denied.name}`,
        }),
      );
      expect(response.status, denied.name).toBe(403);
      const payload = await body<{ error: { code: string; message: string; requestId: string } }>(
        response,
      );
      expect(payload.error, denied.name).toEqual({
        code: "FORBIDDEN",
        message: "エージェント用トークンではこの操作はできません。",
        requestId: response.headers.get("x-request-id"),
      });
      expect(fixture.persist, denied.name).not.toHaveBeenCalled();
      expect(openStoreSession, denied.name).not.toHaveBeenCalled();
      expect(snapshotJson(), denied.name).toBe(before);
    }
  });

  it("[代表値] trash・Note削除が403のあと、Issueはゴミ箱へ行かずNoteも残る", async () => {
    const issue = await ownerIssue("消させない");
    const note = store().createIssueNote("owner-1", issue.id, {
      idempotencyKey: "owner-note",
      body: "残る",
    });
    const trash = await api.postIssueAction(
      call("agent", `/api/v1/issues/${issue.id}?action=trash`, {
        method: "POST",
        idempotencyKey: "agent-trash",
      }),
      issue.id,
    );
    expect(trash.status).toBe(403);
    expect(store().getIssue("owner-1", issue.id).deletedAt).toBeNull();
    const removeNote = await api.deleteIssueNote(
      call("agent", `/api/v1/issues/${issue.id}/notes/${note.id}`, {
        method: "DELETE",
        idempotencyKey: "agent-note-delete",
      }),
      issue.id,
      note.id,
    );
    expect(removeNote.status).toBe(403);
    expect(store().notes.get(note.id)?.deletedAt).toBeNull();
  });

  it("[代表値] bulkが403のあと、対象Issueのversionは変わらない", async () => {
    const issue = await ownerIssue("一括させない");
    const response = await api.bulkUpdateIssues(
      call("agent", "/api/v1/issues/bulk", {
        method: "POST",
        body: {
          idempotencyKey: "agent-bulk",
          issueIds: [issue.id],
          patch: { priority: "urgent" },
        },
      }),
    );
    expect(response.status).toBe(403);
    expect(store().getIssue("owner-1", issue.id).version).toBe(issue.version);
  });

  it("[代表値] 403はBodyを読まないので、壊れたJSONでも400ではなく403", async () => {
    const response = await api.bulkUpdateIssues(
      call("agent", "/api/v1/issues/bulk", { method: "POST", rawBody: "{not json" }),
    );
    expect(response.status).toBe(403);
  });

  it("[代表値] route inventory: GET以外の全ルートは許可3本か拒否表のどちらかに載っている", () => {
    const expected = [
      ...ALLOWED.map((item) => `${item.method} ${item.file}`),
      ...DENIED.map((item) => `${item.method} ${item.file}`),
    ];
    expect(routeMutations()).toEqual([...new Set(expected)].sort());
  });
});

describe("X-Orbit-Agentの申告名（AC-7）", () => {
  const create = (agent: string | null) =>
    api.createIssue(
      call("agent", "/api/v1/issues", {
        method: "POST",
        agent,
        body: { idempotencyKey: `agent-name-${agent}`, title: "申告名チェック" },
      }),
    );

  it("[同値分割] 申告名なし・空文字は400 VALIDATION_ERRORでIssueを作らない", async () => {
    for (const agent of [null, ""]) {
      const response = await create(agent);
      expect(response.status).toBe(400);
      const payload = await body<{
        error: { code: string; fieldErrors: Record<string, string[]> };
      }>(response);
      expect(payload.error.code).toBe("VALIDATION_ERROR");
      expect(payload.error.fieldErrors).toEqual({
        "X-Orbit-Agent": [
          "X-Orbit-Agentに1〜32文字の小文字英数字・-・_でエージェント名を指定してください。",
        ],
      });
    }
    expect(store().listIssues("owner-1")).toEqual([]);
    expect(fixture.persist).not.toHaveBeenCalled();
    expect(openStoreSession).not.toHaveBeenCalled();
  });

  it("[同値分割] 大文字・空白・非ASCII・先頭記号の申告名は400", async () => {
    for (const agent of ["Hermes", "hermes bot", "hérmes", "-hermes"]) {
      const response = await create(agent);
      expect(response.status, agent).toBe(400);
    }
    expect(store().listIssues("owner-1")).toEqual([]);
  });

  it("[代表値] 許可外の更新系は申告名がなくても400ではなく403", async () => {
    const response = await api.bulkUpdateIssues(
      call("agent", "/api/v1/issues/bulk", { method: "POST", agent: null }),
    );
    expect(response.status).toBe(403);
  });

  it("[代表値] X-Requested-Withなしなら403より先に既存の400", async () => {
    const response = await api.bulkUpdateIssues(
      call("agent", "/api/v1/issues/bulk", { method: "POST", requestedWith: false }),
    );
    expect(response.status).toBe(400);
    expect((await body<{ error: { message: string } }>(response)).error.message).toBe(
      "同一OriginのMutationだけを受け付けます。",
    );
  });
});

describe("Activityへの記録（AC-8・AC-9）", () => {
  it("[代表値] 作成・更新・メモ追加のActivityに申告名が付き、Issue詳細にも同じ値が出る", async () => {
    const created = await api.createIssue(
      call("agent", "/api/v1/issues", {
        method: "POST",
        body: { idempotencyKey: "agent-activity-create", title: "記録対象" },
      }),
    );
    const { issue } = await body<IssueBody>(created);
    await api.updateIssue(
      call("agent", `/api/v1/issues/${issue.id}`, {
        method: "PATCH",
        body: { idempotencyKey: "agent-activity-update", version: 1, patch: { priority: "low" } },
      }),
      issue.id,
    );
    await api.createIssueNote(
      call("agent", `/api/v1/issues/${issue.id}/notes`, {
        method: "POST",
        body: { idempotencyKey: "agent-activity-note", body: "メモ" },
      }),
      issue.id,
    );
    const detail = await api.getIssue(
      call("agent", `/api/v1/issues/${issue.id}`, { agent: null }),
      issue.id,
    );
    expect(detail.status).toBe(200);
    const { activity } = await body<ActivityBody>(detail);
    expect(activity.map((event) => event.action).sort()).toEqual(
      ["created", "note.created", "updated"].sort(),
    );
    for (const event of activity)
      expect(event).toMatchObject({
        actorType: "user",
        actorCredential: "agent_token",
        claimedAgent: "hermes",
      });
  });

  it("[代表値] Cycle自動割当のActivityには申告名を付けない", async () => {
    await api.bootstrap(call("owner", "/api/v1/bootstrap", { agent: null }));
    store().updateCycleSettings("owner-1", {
      idempotencyKey: "settings-auto",
      durationWeeks: 2,
      startWeekday: 1,
      autoAddToCurrentCycle: true,
    });
    const response = await api.createIssue(
      call("agent", "/api/v1/issues", {
        method: "POST",
        body: {
          idempotencyKey: "agent-auto-cycle",
          title: "着手済み",
          statusId: workflowState("started").id,
        },
      }),
    );
    const { issue } = await body<IssueBody>(response);
    const events = agentActivities(issue.id);
    const created = events.find((event) => event.action === "created")!;
    const automatic = events.find((event) => event.action === "cycle.auto_assigned")!;
    expect(created).toMatchObject({ actorCredential: "agent_token", claimedAgent: "hermes" });
    expect(automatic.actorType).toBe("system:automation");
    expect(automatic).not.toHaveProperty("actorCredential");
    expect(automatic).not.toHaveProperty("claimedAgent");
  });

  it("[代表値] 同じidempotencyKeyを別の申告名で再送しても、最初の申告名のActivity1件のまま", async () => {
    const send = (agent: string) =>
      api.createIssue(
        call("agent", "/api/v1/issues", {
          method: "POST",
          agent,
          body: { idempotencyKey: "agent-replay", title: "再送" },
        }),
      );
    const first = await body<IssueBody>(await send("hermes"));
    const second = await send("grok");
    expect(second.status).toBe(201);
    expect((await body<IssueBody>(second)).issue).toEqual(first.issue);
    const events = agentActivities(first.issue.id);
    expect(events).toHaveLength(1);
    expect(events[0].claimedAgent).toBe("hermes");
  });

  it("[代表値] 全権トークンはX-Orbit-Agentを付けても今のまま成功し、Activityに2項目を持たない", async () => {
    const created = await api.createIssue(
      call("owner", "/api/v1/issues", {
        method: "POST",
        body: { idempotencyKey: "owner-create", title: "全権" },
      }),
    );
    expect(created.status).toBe(201);
    const { issue } = await body<IssueBody>(created);
    const updated = await api.updateIssue(
      call("owner", `/api/v1/issues/${issue.id}`, {
        method: "PATCH",
        body: { idempotencyKey: "owner-update", version: 1, patch: { priority: "low" } },
      }),
      issue.id,
    );
    expect(updated.status).toBe(200);
    const note = await api.createIssueNote(
      call("owner", `/api/v1/issues/${issue.id}/notes`, {
        method: "POST",
        body: { idempotencyKey: "owner-note", body: "メモ" },
      }),
      issue.id,
    );
    expect(note.status).toBe(201);
    const bulk = await api.bulkUpdateIssues(
      call("owner", "/api/v1/issues/bulk", {
        method: "POST",
        body: { idempotencyKey: "owner-bulk", issueIds: [issue.id], patch: { priority: "high" } },
      }),
    );
    expect(bulk.status).toBe(200);
    const trash = await api.postIssueAction(
      call("owner", `/api/v1/issues/${issue.id}?action=trash`, {
        method: "POST",
        idempotencyKey: "owner-trash",
      }),
      issue.id,
    );
    expect(trash.status).toBe(200);
    for (const event of agentActivities(issue.id)) {
      expect(event).not.toHaveProperty("actorCredential");
      expect(event).not.toHaveProperty("claimedAgent");
    }
  });

  it("[代表値] ブラウザ（emailのJWT）でX-Orbit-Agentを付けた作成も2項目を持たない", async () => {
    const response = await api.createIssue(
      call("browser", "/api/v1/issues", {
        method: "POST",
        body: { idempotencyKey: "browser-create", title: "ブラウザ" },
      }),
    );
    expect(response.status).toBe(201);
    const { issue } = await body<IssueBody>(response);
    for (const event of agentActivities(issue.id)) {
      expect(event).not.toHaveProperty("actorCredential");
      expect(event).not.toHaveProperty("claimedAgent");
    }
  });
});
