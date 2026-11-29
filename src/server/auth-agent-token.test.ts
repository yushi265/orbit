import type { D1Database } from "@cloudflare/workers-types";
import { beforeEach, describe, expect, it, vi } from "vitest";

const authFixture = vi.hoisted(() => ({
  payload: {} as Record<string, unknown>,
}));
vi.mock("jose", () => ({
  createRemoteJWKSet: vi.fn(() => ({ mocked: true })),
  jwtVerify: vi.fn(async () => ({ payload: authFixture.payload })),
}));

import { resolveOwner, type RuntimeEnvironment } from "./auth";

const OWNER_CLIENT_ID = "bot-client.access";
const AGENT_CLIENT_ID = "agent-client.access";

class OwnerD1 {
  constructor(private readonly email: string | null) {}
  readonly boundValues: unknown[][] = [];
  prepare(_query: string) {
    const row = {
      id: "owner-1",
      name: "Owner",
      email: this.email,
      avatar_url: null,
      created_at: 1_700_000_000_000,
    };
    const statement = {
      bind: (...values: unknown[]) => {
        this.boundValues.push(values);
        return statement;
      },
      first: async () => (this.email === null ? null : row),
      all: async () => ({ results: this.email === null ? [] : [row] }),
      raw: async () =>
        this.email === null ? [] : [[row.id, row.name, row.email, null, row.created_at]],
    };
    return statement;
  }
}

class FailingD1 {
  prepare() {
    throw new Error("database unavailable");
  }
}

function environment(
  database: unknown,
  clientIds: { owner?: string | null; agent?: string | null } = {},
  overrides: Record<string, string> = {},
): RuntimeEnvironment {
  const owner = clientIds.owner === undefined ? OWNER_CLIENT_ID : clientIds.owner;
  const agent = clientIds.agent === undefined ? AGENT_CLIENT_ID : clientIds.agent;
  return {
    APP_ENV: "production",
    OWNER_USER_ID: "owner-1",
    OWNER_EMAIL: "owner@example.com",
    ACCESS_TEAM_DOMAIN: "orbit-team",
    ACCESS_AUD: "orbit-audience",
    ...(owner === null ? {} : { ACCESS_SERVICE_TOKEN_CLIENT_ID: owner }),
    ...(agent === null ? {} : { ACCESS_AGENT_SERVICE_TOKEN_CLIENT_ID: agent }),
    ...overrides,
    DB: database as D1Database,
  } as unknown as RuntimeEnvironment;
}

function request(headers: Record<string, string> = { "Cf-Access-Jwt-Assertion": "jwt" }) {
  return new Request("https://orbit.example/api/v1/issues", { headers });
}

function servicePayload(overrides: Record<string, unknown> = {}) {
  return { type: "app", common_name: AGENT_CLIENT_ID, sub: "", ...overrides };
}

async function expectUnauthorizedWithoutDb(env: RuntimeEnvironment, database: OwnerD1) {
  const prepare = vi.spyOn(database, "prepare");
  await expect(resolveOwner(request(), env)).rejects.toMatchObject({
    status: 401,
    code: "AUTH_REQUIRED",
  });
  expect(prepare).not.toHaveBeenCalled();
}

describe("agent service token authentication", () => {
  beforeEach(() => {
    authFixture.payload = servicePayload();
  });

  it("[デシジョンテーブル] #1 全権Client ID一致・エージェント用Client IDが別値 → credential owner", async () => {
    authFixture.payload = servicePayload({ common_name: OWNER_CLIENT_ID });
    const database = new OwnerD1("owner@example.com");
    await expect(resolveOwner(request(), environment(database))).resolves.toEqual({
      userId: "owner-1",
      email: "owner@example.com",
      accessAuthenticated: true,
      credential: "owner",
    });
    expect(database.boundValues).toEqual([["owner-1"]]);
  });

  it("[デシジョンテーブル] #1' エージェント用Client ID未設定でも全権トークンは今と同じく通る", async () => {
    authFixture.payload = servicePayload({ common_name: OWNER_CLIENT_ID });
    for (const agent of [null, ""]) {
      await expect(
        resolveOwner(request(), environment(new OwnerD1("owner@example.com"), { agent })),
      ).resolves.toMatchObject({ userId: "owner-1", credential: "owner" });
    }
  });

  it("[デシジョンテーブル] #2 エージェント用Client ID一致・sub空 → credential agent_tokenでOwner本人", async () => {
    const database = new OwnerD1("owner@example.com");
    await expect(resolveOwner(request(), environment(database))).resolves.toEqual({
      userId: "owner-1",
      email: "owner@example.com",
      accessAuthenticated: true,
      credential: "agent_token",
    });
    expect(database.boundValues).toEqual([["owner-1"]]);
  });

  it("[デシジョンテーブル] #2' 全権Client ID未設定でもエージェント用トークンは通る", async () => {
    for (const owner of [null, ""]) {
      await expect(
        resolveOwner(request(), environment(new OwnerD1("owner@example.com"), { owner })),
      ).resolves.toMatchObject({ credential: "agent_token" });
    }
  });

  it("[デシジョンテーブル] #3 2つのClient IDが同じ値 → 401・DB未照会", async () => {
    authFixture.payload = servicePayload({ common_name: "same.access" });
    const database = new OwnerD1("owner@example.com");
    await expectUnauthorizedWithoutDb(
      environment(database, { owner: "same.access", agent: "same.access" }),
      database,
    );
  });

  it("[デシジョンテーブル] #4 どちらのClient IDとも不一致 → 401・DB未照会", async () => {
    authFixture.payload = servicePayload({ common_name: "other-client.access" });
    const database = new OwnerD1("owner@example.com");
    await expectUnauthorizedWithoutDb(environment(database), database);
  });

  it("[デシジョンテーブル] #5 両方未設定・空文字 → 401・DB未照会", async () => {
    for (const value of [null, ""]) {
      for (const commonName of [AGENT_CLIENT_ID, ""]) {
        authFixture.payload = servicePayload({ common_name: commonName });
        const database = new OwnerD1("owner@example.com");
        await expectUnauthorizedWithoutDb(
          environment(database, { owner: value, agent: value }),
          database,
        );
      }
    }
  });

  it("[デシジョンテーブル] #6 エージェント用Client ID一致でもsubが空でない → 401・DB未照会", async () => {
    for (const sub of ["x", undefined]) {
      authFixture.payload = servicePayload({ sub });
      const database = new OwnerD1("owner@example.com");
      await expectUnauthorizedWithoutDb(environment(database), database);
    }
  });

  it("[デシジョンテーブル] #7 common_nameが文字列以外 → 401・DB未照会", async () => {
    for (const commonName of [123, null, [AGENT_CLIENT_ID]]) {
      authFixture.payload = servicePayload({ common_name: commonName });
      const database = new OwnerD1("owner@example.com");
      await expectUnauthorizedWithoutDb(environment(database), database);
    }
  });

  it("[代表値] エージェント用トークンでOwner行なし → 401 / 照会失敗 → 500", async () => {
    await expect(resolveOwner(request(), environment(new OwnerD1(null)))).rejects.toMatchObject({
      status: 401,
      code: "AUTH_REQUIRED",
    });
    await expect(resolveOwner(request(), environment(new FailingD1()))).rejects.toMatchObject({
      status: 500,
      code: "INTERNAL_ERROR",
    });
  });

  it("[代表値] common_nameなし・emailがOwnerのJWT → credential owner", async () => {
    authFixture.payload = { email: "owner@example.com", sub: "user-1" };
    await expect(
      resolveOwner(request(), environment(new OwnerD1("owner@example.com"))),
    ).resolves.toMatchObject({ userId: "owner-1", credential: "owner" });
  });

  it("[代表値] developmentでJWTなしのdev ownerはcredential owner", async () => {
    await expect(
      resolveOwner(
        request({}),
        environment(new OwnerD1("owner@example.com"), {}, { APP_ENV: "development" }),
      ),
    ).resolves.toMatchObject({ accessAuthenticated: false, credential: "owner" });
  });
});
