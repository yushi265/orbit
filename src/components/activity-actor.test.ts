import { describe, expect, it } from "vitest";
import { activityActorLabel } from "./OrbitApp";

describe("activityActorLabel", () => {
  it("[デシジョンテーブル] エージェント用トークンかつ申告名ありのときだけ「エージェント（申告: 名前）」", () => {
    expect(
      activityActorLabel({
        actorType: "user",
        actorCredential: "agent_token",
        claimedAgent: "hermes",
      }),
    ).toBe("エージェント（申告: hermes）");
    expect(activityActorLabel({ actorType: "user" })).toBeNull();
    expect(activityActorLabel({ actorType: "user", actorCredential: "agent_token" })).toBeNull();
    expect(activityActorLabel({ actorType: "system:automation" })).toBeNull();
  });
});
