# FEAT-agent-service-token: service 詳細設計

> 共有契約（`src/shared/contracts/`）の変更もこのファイルが正本（service が所有し、ui は参照する）。

## 担保 AC（[index.md](./index.md) の AC からの引用）

- **AC-1**: production で、検証済みJWTの`common_name`が`ACCESS_AGENT_SERVICE_TOKEN_CLIENT_ID`と一致し、かつ`sub`が空文字のとき、`resolveOwner`はOwner本人（`OWNER_USER_ID` / `OWNER_EMAIL`）の`OwnerContext`を`credential: "agent_token"`付きで返す。Owner行の照合は全権トークンと同じく行う。
- **AC-2**: `common_name`が`ACCESS_SERVICE_TOKEN_CLIENT_ID`と一致するJWT（全権トークン）と、`common_name`を持たない人間ログインのJWTは、従来と同じ判定で`credential: "owner"`になり、全APIの挙動・応答・Activityが今と同じである。
- **AC-3**: `common_name`を持つJWTで、どちらのClient IDとも一致しない・両方未設定・`sub`が空文字でない・2つのSecretが同じ値のときは`401 AUTH_REQUIRED`を返し、DBを照会しない。
- **AC-4**: エージェント用トークンでは、`/api/v1`のGET（HEAD・OPTIONSを含む）はすべて全権トークンと同じ応答を返す。
- **AC-5**: エージェント用トークンでは、更新系のうち`POST /api/v1/issues`、`PATCH /api/v1/issues/:issueId`、`POST /api/v1/issues/:issueId/notes`の3つだけが、全権トークンと同じ入力検証・結果（201/200/400/404/409/423）になる。
- **AC-6**: エージェント用トークンでは、AC-5の3つ以外の更新系（アーカイブ・復元・ゴミ箱・削除・一括変更・並べ替え・Relation・Noteの編集/削除・Project/Label/Cycle/View/ステータス/設定/通知既読/Recent/Maintenance Run）は`403 FORBIDDEN`（`{ error: { code: "FORBIDDEN", message, requestId } }`）を返し、Body・Idempotency-Keyを読まず、Snapshotを保存せず、Receipt・Activity・Outboxを残さない。
- **AC-7**: エージェント用トークンの更新系（AC-5の3つ）は`X-Orbit-Agent`ヘッダーが必須で、値は`^[a-z0-9][a-z0-9_-]{0,31}$`（1〜32文字）。欠けている・空・形式違反のときは`400 VALIDATION_ERROR`（`fieldErrors: { "X-Orbit-Agent": [...] }`）を返し、何も保存しない。403の対象（AC-6）には先に403を返す。GETではこのヘッダーを見ない。
- **AC-8**: エージェント用トークンで成功した作成・更新・メモ追加のActivity（`created` / `updated` / `note.created`）は、`actorType: "user"`のまま`actorCredential: "agent_token"`と`claimedAgent: <ヘッダーの値>`を持ち、`GET /api/v1/issues/:issueId`の`activity`にも同じ2項目が出る。同じ操作から派生する`cycle.auto_assigned`（`system:automation`）には付けない。
- **AC-9**: 全権トークン・ブラウザ操作のActivityは`actorCredential` / `claimedAgent`を持たない。`X-Orbit-Agent`ヘッダーを付けて送っても無視する。
- **AC-10**: D1へ保存するSnapshotでは`actorCredential` / `claimedAgent`をActivityの`after.__orbitActor`へ移し、読み込み時に元へ戻す。この形式のSnapshotを、この機能を入れる前の版（`e8d4b57`）のStoreが読み込め、そのIssue詳細が`200`を返し、旧版で編集して保存した後に新版へ戻しても申告名が残る。壊れた・未知versionの`__orbitActor`はSession読込を拒否し、D1を上書きしない。
- **AC-12**: `docs/external-api.md`にエージェント用トークンの節（ヘッダー、できること・できないことの表、403/400の例、初期設定と無効化の手順）を足し、`docs/deployment.md`のSecret一覧に`ACCESS_AGENT_SERVICE_TOKEN_CLIENT_ID`（任意）を追記する。`docs/ai-dlc/codekb/shared.md`の外部botの項を更新する。
- **AC-13**: `scripts/orbit-api.mjs`は、環境変数`ORBIT_AGENT_NAME`が空でなければ更新系（GET・HEAD以外）に`X-Orbit-Agent: <ORBIT_AGENT_NAME>`を付ける。GET・HEADには付けず、未設定・空文字なら今と同じヘッダーのまま。`orbit-api`スキルに`ORBIT_AGENT_NAME`と、エージェント用トークンでは403になる操作があることを書く。

## このレイヤーが公開する契約（外部インターフェース）

| 操作 | 名前 / パス | 入出力・型・制約 | 認証・アクセス制御 | 用途 |
|------|------------|-----------------|-------------------|------|
| 追加 | Secret `ACCESS_AGENT_SERVICE_TOKEN_CLIENT_ID` | 任意の文字列（エージェント用Service TokenのClient ID。例: `yyyy.access`）。未設定・空文字ならエージェント用トークンは無効（401） | Access JWTを検証する経路（production、およびJWT付きのdevelopment）で参照 | エージェント用Client IDの登録 |
| 変更 | `OwnerContext`（`src/server/auth.ts`） | `credential: "owner" \| "agent_token"`を追加（必須）。local / developmentのdev ownerは`"owner"` | — | 権限判定 |
| 変更 | `withOwner(request, handler, dependencies?, access?)`（`src/server/http.ts`） | `access?: { agentWritable?: true }`を追加。handlerへ渡す`HandlerContext`に`actor: RequestActor`を追加 | 下記「権限の判定順」 | 全`/api/v1` |
| 追加 | `RequestActor`（`src/server/model.ts`） | `{ credential: "owner" } \| { credential: "agent_token"; claimedAgent: string }` | — | Store methodへ渡す操作者 |
| 追加 | リクエストヘッダー `X-Orbit-Agent` | `agentNameSchema` = `z.string().regex(/^[a-z0-9][a-z0-9_-]{0,31}$/)`（`src/shared/contracts/agent.ts`、新規） | エージェント用トークンの更新系だけで必須。ほかでは読まない | 申告名 |
| 追加 | ErrorCode `FORBIDDEN` | `src/server/errors.ts`の`ErrorCode`と`src/shared/contracts/errors.ts`の`errorCodeValues` / `ERROR_STATUS_BY_CODE`（403）に追加。`forbidden(message)`ヘルパーを`errors.ts`に追加 | — | 403応答 |
| 変更 | `ActivityEvent`（`src/server/model.ts`） | 任意項目`actorCredential?: "agent_token"`・`claimedAgent?: string`を追加（両方あるか両方ないか） | — | 操作者の記録 |
| 変更 | `activityViewSchema`（`src/shared/contracts/issue-detail.ts`） | `actorCredential: z.literal("agent_token").optional()`・`claimedAgent: agentNameSchema.optional()`を追加。片方だけのときはparse失敗（`superRefine`） | — | Issue詳細の`activity[]` |
| 変更 | Store method | `createIssue(userId, input, bypassLock = false, actor = OWNER_ACTOR)`・`updateIssue(userId, input, runId?, actor = OWNER_ACTOR)`・`createIssueNote(userId, issueId, input, actor = OWNER_ACTOR)` | — | Activityへの記録 |
| 変更 | D1 Snapshot codec（`src/server/store-snapshot-compat.ts`） | 下記「D1境界での退避形式」 | — | ロールバック互換 |

### 認証の判定表（`jwtVerify`成功後・`common_name`がある場合）

`O` = `ACCESS_SERVICE_TOKEN_CLIENT_ID`、`A` = `ACCESS_AGENT_SERVICE_TOKEN_CLIENT_ID`（未設定と空文字は同じ扱い）。`common_name`がないJWTは今の`email`照合のまま（`credential: "owner"`）。

| # | `O` | `A` | `common_name` | `sub` | 結果 |
|---|-----|-----|---------------|-------|------|
| 1 | 設定 | 任意（`O`と別値 or 未設定） | = `O` | `""` | Owner照合へ → `credential: "owner"`（今と同じ） |
| 2 | 任意（`A`と別値 or 未設定） | 設定 | = `A` | `""` | Owner照合へ → `credential: "agent_token"` |
| 3 | 設定 | 設定・`O`と同値 | = `O`（= `A`） | `""` | 401（設定ミス） |
| 4 | 任意 | 任意 | `O`・`A`のどちらとも不一致 | `""` | 401 |
| 5 | 未設定 | 未設定 | 任意の文字列 | `""` | 401 |
| 6 | 任意 | 任意 | = `O`または`A` | `""`以外 | 401 |
| 7 | 任意 | 任意 | 文字列以外 | 任意 | 401 |

Owner照合（`findOwnedUser(OWNER_USER_ID, OWNER_EMAIL)`）の結果は今と同じ（行なし401、照会失敗500）。

### 権限の判定順（`withOwner`）

1. local モードの接続元検査（既存）。
2. 更新系（GET / HEAD / OPTIONS以外）で`X-Requested-With: XMLHttpRequest`がなければ400（既存）。
3. `resolveOwner`（上の判定表）。
4. `credential === "agent_token"`かつ更新系かつ`access?.agentWritable !== true` → `403 FORBIDDEN`「エージェント用トークンではこの操作はできません。」。Store Sessionを開かない。
5. `credential === "agent_token"`かつ更新系 → `X-Orbit-Agent`を`agentNameSchema`で検証。失敗は`400 VALIDATION_ERROR`、`fieldErrors: { "X-Orbit-Agent": ["X-Orbit-Agentに1〜32文字の小文字英数字・-・_でエージェント名を指定してください。"] }`。Store Sessionを開かない。
6. `actor`を決める: 5を通ったら`{ credential: "agent_token", claimedAgent }`、それ以外（全権トークン・ブラウザ・エージェント用トークンのGET）は`OWNER_ACTOR`（`{ credential: "owner" }`）。全権トークン・ブラウザでは`X-Orbit-Agent`を読まない。GETはActivityを記録しないので、エージェント用トークンのGETを`OWNER_ACTOR`で扱っても記録は変わらない。
7. 以降は今と同じ（Session・handler・Cycle進捗・persist）。

### 許可するエンドポイント一覧（`src/routes/api/v1/`の実ルートと照合済み・2026-11-29 `e8d4b57`）

| ルートファイル | メソッド | handler（`src/server/api.ts`） | エージェント用トークン |
|---|---|---|---|
| `bootstrap.ts` | GET | `bootstrap` | 許可 |
| `issues/index.ts` | GET | `listIssues` | 許可 |
| `issues/index.ts` | POST | `createIssue` | **許可**（`agentWritable`） |
| `issues/$issueId.ts` | GET | `getIssue` | 許可 |
| `issues/$issueId.ts` | PATCH | `updateIssue` | **許可**（`agentWritable`。1件の全項目） |
| `issues/$issueId.ts` | POST（`?action=archive\|restore\|trash`） | `postIssueAction` → `archiveIssue` / `restoreIssue` / `trashIssue` | 403 |
| `issues/$issueId/notes.ts` | POST | `createIssueNote` | **許可**（`agentWritable`） |
| `issues/$issueId/notes/$noteId.ts` | PATCH / DELETE | `updateIssueNote` / `deleteIssueNote` | 403 |
| `issues/$issueId/relations.ts` | POST | `createIssueRelation` | 403 |
| `issues/$issueId/relations/$relationId.ts` | DELETE | `deleteIssueRelation` | 403 |
| `issues/bulk.ts` | POST | `bulkUpdateIssues` | 403 |
| `issues/reorder.ts` | POST | `reorderIssue` | 403 |
| `projects/index.ts` | GET | `listProjects` | 許可 |
| `projects/index.ts` | POST | `createProject` | 403 |
| `projects/$projectId.ts` | PATCH / POST（archive・restore・delete） | `updateProject` / `postProjectAction` | 403 |
| `projects/reorder.ts` | POST | `reorderProject` | 403 |
| `labels/index.ts` | GET | `listLabels` | 許可 |
| `labels/index.ts` | POST | `createLabel` | 403 |
| `labels/$labelId.ts` | PATCH / DELETE | `updateLabel` / `deleteLabel` | 403 |
| `cycles/index.ts` | GET | `listCycles` | 許可 |
| `cycles/$cycleId.ts` | PATCH / POST | `updateCycleMetadata` / `closeCycle` | 403 |
| `cycles/$cycleId/schedule.ts` | PATCH | `updateCycleSchedule` | 403 |
| `cycles/$cycleId/start.ts` | POST | `startCycle` | 403 |
| `cycle-settings.ts` | PATCH | `updateCycleSettings` | 403 |
| `views/index.ts` | GET | `listViews` | 許可 |
| `views/index.ts` | POST | `createView` | 403 |
| `views/$viewId.ts` | PATCH / DELETE | `updateView` / `deleteView` | 403 |
| `workflow-states/index.ts` | GET | `listWorkflowStates` | 許可 |
| `workflow-states/index.ts` | POST | `createWorkflowState` | 403 |
| `workflow-states/$workflowStateId.ts` | PATCH / DELETE | `updateWorkflowState` / `deleteWorkflowState` | 403 |
| `search.ts` | GET | `searchIssues` | 許可 |
| `recent.ts` | GET | `listRecent` | 許可 |
| `recent-issue-views.ts` | POST | `recordRecentIssueView` | 403 |
| `recent-searches.ts` | POST | `recordRecentSearch` | 403 |
| `notifications/index.ts` | GET | `listNotifications` | 許可 |
| `notifications/$notificationId.ts` | PATCH | `markNotification` | 403 |
| `preferences.ts` | PATCH | `updatePreferences` | 403 |
| `background-runs/index.ts` | POST | `startBackgroundRun` | 403 |
| `background-runs/current.ts` | GET | `currentBackgroundRun` | 許可 |
| `background-runs/$runId.ts` | GET | `getBackgroundRun` | 許可 |
| `background-runs/$runId/continue.ts` | POST | `continueBackgroundRun` | 403 |
| `background-runs/$runId/resume.ts` | POST | `resumeBackgroundRun` | 403 |

- GETは`withOwner`が一律に通す（handlerの宣言は不要）。ほかのhandlerは`access`を渡さないので既定で403。
- 作成・PATCHの入力契約（`createIssueInputSchema` / `updateIssueInputSchema`）は変えない。`projectId` / `cycleId` / `parentId` / `labelIds`（既存Labelのみ）も今と同じく指定できる（index.md Q1でyukiが決定）。

### 403の応答

```http
HTTP/1.1 403 Forbidden
content-type: application/json; charset=utf-8
cache-control: no-store
x-request-id: req_...

{ "error": { "code": "FORBIDDEN", "message": "エージェント用トークンではこの操作はできません。", "requestId": "req_..." } }
```

### 記録のデータ形

メモリ上・APIの形（`ActivityEvent` / `activity[]`）:

```json
{
  "id": "activity_...",
  "userId": "owner-1",
  "entityType": "issue",
  "entityId": "issue_...",
  "action": "created",
  "actorType": "user",
  "actorCredential": "agent_token",
  "claimedAgent": "hermes",
  "before": null,
  "after": { "identifier": "ORB-12", "title": "牛乳を買う" },
  "createdAt": 1764400000000
}
```

- `actorCredential` = どの資格情報で来たか（Accessが検証済み）。`claimedAgent` = エージェントの申告（未検証）。全権トークン・ブラウザ・`system:*`のActivityには両方とも付けない（キー自体を持たない）。
- 付けるのは`recordActivity`のうち`createIssue`の`created`、`updateIssue`の`updated`、`createIssueNote`の`note.created`だけ。`recordAutomaticCycleAssignment`（`cycle.auto_assigned` / `system:automation`）は引数を受け取らない。
- 冪等な再送（Receipt一致）はActivityを作らないので、最初の記録の申告名が残る。

### D1境界での退避形式（`encodeStoreSnapshot` / `decodeStoreSnapshot`）

encode（D1へ書く直前）: `actorCredential`を持つActivityごとに、2項目を消して`after`へ移す。

```json
"after": {
  "identifier": "ORB-12",
  "title": "牛乳を買う",
  "__orbitActor": { "version": 1, "actorCredential": "agent_token", "claimedAgent": "hermes" }
}
```

- `after`が`null`なら`{ "__orbitActor": {...} }`を作る（今の許可操作では起きないが、形を決めておく）。decodeで`__orbitActor`だけだった`after`は`null`へ戻す。
- decode（D1から読んだ直後）: `after.__orbitActor`があれば検証して2項目へ戻し、`__orbitActor`を消す。`version !== 1`・`actorCredential !== "agent_token"`・`claimedAgent`が`agentNameSchema`違反・余計なキー・Activity側にも2項目が既にある、のどれかなら既存codecと同じ固定Errorで読込を拒否し、D1を上書きしない。
- `__orbitActor`は公開API・Receipt・Run内部のrollback（`toSnapshot`）に出ない（codecはD1 Sessionのread/write直前だけで動く。既存方針）。
- 旧版（`e8d4b57`）で読めること: 旧`isSnapshot`はActivityの`actorType`が3値かとstring項目しか見ず、`after`の中を見ない。旧`getIssueDetail`は`after`を`publicActivityChangeSchema`（`z.record`・キーに`mutationkey` / `locktoken` / `admissiontoken` / `cookie` / `email`を含むと拒否）に通すだけで、`__orbitactor`は通る。旧Storeは`activities`をそのまま保持して保存する。
- `OrbitStore.isSnapshot`（新版）はActivityの`actorCredential`が`"agent_token"`か未定義、`claimedAgent`がstringか未定義で、両方あるか両方ないかを検証する（不正ならSnapshot拒否＝既存の検証と同じ強さ）。

## このレイヤーが依存する下位の契約（呼び出す相手）

- `jose.jwtVerify`（既存）、`findOwnedUser(db, userId, email)`（変更なし）。
- `readStoreSnapshot` / `writeStoreSnapshot`（変更なし）。D1 schema・migrationは変更しない。

## 実装配置

- `src/server/auth.ts`: `OwnerContext.credential`、判定表 #1〜#7、Secret `ACCESS_AGENT_SERVICE_TOKEN_CLIENT_ID`の読み込み。
- `src/server/http.ts`: `withOwner`の第4引数`access`、判定順4〜6、`HandlerContext.actor`。
- `src/server/errors.ts` / `src/shared/contracts/errors.ts`: `FORBIDDEN`（403）と`forbidden()`。
- `src/shared/contracts/agent.ts`（新規）: `agentNameSchema`と`AGENT_NAME_HEADER = "X-Orbit-Agent"`。`src/shared/contracts/index.ts`から再export。
- `src/shared/contracts/issue-detail.ts`: `activityViewSchema`の2項目。
- `src/server/model.ts`: `ActivityEvent`の2項目、`RequestActor`、`OWNER_ACTOR`。
- `src/server/store.ts`: `recordActivity`の引数に`actor`、`createIssue` / `updateIssue` / `createIssueNote`の`actor`引数、`isSnapshot`の検証、`getIssueDetail`はそのまま（2項目は`mutationKey`除去後に残る）。
- `src/server/api.ts`: `createIssue` / `updateIssue` / `createIssueNote`だけ`withOwner(..., {}, { agentWritable: true })`にし、`actor`をStoreへ渡す。
- `src/server/store-snapshot-compat.ts`: `__orbitActor`のencode / decode。
- 既存テスト: `OwnerContext.credential`が必須になるので、`resolveOwner`の戻り値を`toEqual`で固定している期待値（`auth-service-token.test.ts`・`auth-owner-boundary.test.ts`）と、`resolveOwner`を差し替えるOwner fixture（`store-session.test.ts`ほか）に`credential: "owner"`を足す。判定・期待値はほかに変えない。`ERROR_STATUS_BY_CODE`を丸ごと固定している`src/shared/contracts.test.ts`には`FORBIDDEN: 403`を足す。
- テスト: `src/server/auth-agent-token.test.ts`（新規）、`src/server/api-agent-token.test.ts`（新規）、`src/server/store-snapshot-compat.test.ts`（追記）、`src/shared/contracts/contracts.test.ts`（追記）。
- 文書: `docs/external-api.md`、`docs/deployment.md`、`docs/ai-dlc/codekb/shared.md`、`docs/architecture.md`（認証の節があれば1行）。
- CLI・スキル（AC-13）: `scripts/orbit-api.mjs`の`buildRequest`で、更新系のときだけ`env.ORBIT_AGENT_NAME`を`X-Orbit-Agent`に入れる（形式の検証はserviceの400に任せ、CLIでは二重に持たない）。`.claude/skills/orbit-api/SKILL.md`の前提表に`ORBIT_AGENT_NAME`を足し、403の操作は全権トークンへ切り替えずユーザーに頼むと書く。

### docs/external-api.md に足す節（AC-12）

見出し「エージェント用トークン」を「初期設定（Owner作業）」の後に足す。内容:

1. 全権トークンとの違い（できること・できないことの表＝上の一覧を「読む / 足す / 変える・完了 / メモ / それ以外は403」に要約）。
2. 必須ヘッダー: `CF-Access-Client-Id` / `CF-Access-Client-Secret`（エージェント用）、更新系では`X-Requested-With: XMLHttpRequest`と`X-Orbit-Agent: <名前>`。名前の規則（小文字英数字・`-`・`_`、1〜32文字）と、検証されない申告で「履歴に表示されるだけ」であること。
3. curl例: TODO追加（`dueAt`なし）、タスク追加（`dueAt`つき・既存Labelを`labelIds`で付ける）、完了、メモ。
4. 403と400（`X-Orbit-Agent`欠落）のレスポンス例。
5. 初期設定・無効化の手順（下の「デプロイ後のyuki作業」と同じ内容）。
6. 冒頭の「botはOwner本人と同じ権限で…」の文を、全権トークンの説明として残し、エージェント用トークンへの参照を1文足す。

### デプロイ後のyuki作業（docs/external-api.md と progress に転記する）

1. Cloudflare Zero Trust の **Access controls > Service credentials > Service tokens** で、エージェント用のService Tokenを新しく作る（名前の例: `orbit-agents`）。Client IDとClient Secretを控える（Secretは作成時しか表示されない）。全権トークンには触らない。
2. orbitのAccess applicationで、Action=**Service Auth**のpolicyに作ったService Tokenを追加する（既存の全権トークンのService Auth policyにIncludeを足すか、同じActionのpolicyを1つ追加する）。Owner向けのAllow policyは残す。
3. Client IDをWorkerのSecretへ登録する（全権トークンと**別の値**であることを確認する。同じ値だとService Token経由が全部401になる）。

   ```bash
   pnpm exec wrangler secret put ACCESS_AGENT_SERVICE_TOKEN_CLIENT_ID --env production
   ```

4. 再デプロイ後、エージェント用の資格情報で`GET /api/v1/bootstrap`が200、`X-Orbit-Agent`付きの`POST /api/v1/issues`が201、`POST /api/v1/issues/bulk`が403になることを確認する（作ったIssueはゴミ箱へ。ゴミ箱操作はエージェント用トークンでは403なので画面か全権トークンで行う）。
5. Client ID・Client Secretをエージェント（のちにagent-hub）へ渡す。プロンプトやログに出さない。
6. 無効化: Cloudflare側でService Tokenを失効させるか、Secretを削除して再デプロイする（未設定の間はエージェント用トークンが全部401）。

## 異常系挙動

| シナリオ | 本レイヤーの挙動（エラーコード・レスポンス／表示・ログ） |
|---|---|
| どちらのClient IDとも一致しない / 両方未設定 / `sub`が空でない | 401 `AUTH_REQUIRED`「認証情報を確認できません。」。DBを照会しない |
| `O`と`A`が同じ値 | 401 `AUTH_REQUIRED`「認証情報を確認できません。」。DBを照会しない |
| エージェント用トークンでOwner行なし / 照会失敗 | 401 `AUTH_REQUIRED`「所有者を確認できません。」/ 500 `INTERNAL_ERROR`（今と同じ） |
| エージェント用トークンで許可外の更新系 | 403 `FORBIDDEN`。Store Session・Body・Idempotency-Keyを読まない。persistしない |
| エージェント用トークンで`?action=`不正のPOST `/issues/:id` | 403 `FORBIDDEN`（`postIssueAction`は`agentWritable`を宣言しないので、actionの検証より先） |
| `X-Requested-With`なし | 400 `VALIDATION_ERROR`（既存。403・申告名の検証より先） |
| `X-Orbit-Agent`欠落・空・形式違反（許可された更新系） | 400 `VALIDATION_ERROR`、`fieldErrors["X-Orbit-Agent"]`。persistしない |
| 許可された更新系の入力不正・404・409・423 | 全権トークンと同じ（既存の挙動）。Activityは残らない |
| D1の`__orbitActor`が不正 | 既存codecと同じ固定Errorで読込拒否→500。D1を上書きしない。Errorメッセージに申告名・Snapshot内容を入れない |

## テストケース（技法注記付き）

### auth-agent-token.test.ts（jose mock + D1 stub。既存`auth-service-token.test.ts`と同じ構成）

- [デシジョンテーブル] 判定表 #1: `common_name`=`O`・`sub`=""・`A`設定あり（別値） → `credential: "owner"`、userId/email/`accessAuthenticated: true`（AC-2）
- [デシジョンテーブル] 判定表 #1': `A`未設定でも #1 と同じ結果（全権トークンだけの今の本番設定）（AC-2）
- [デシジョンテーブル] 判定表 #2: `common_name`=`A`・`sub`="" → `credential: "agent_token"`、Owner照合が`OWNER_EMAIL`で呼ばれる（AC-1）
- [デシジョンテーブル] 判定表 #2': `O`未設定でも #2 は通る（AC-1）
- [デシジョンテーブル] 判定表 #3: `O`=`A`の設定で`common_name`=その値 → 401、DB未照会（AC-3）
- [デシジョンテーブル] 判定表 #4: どちらとも不一致 → 401、DB未照会（AC-3）
- [デシジョンテーブル] 判定表 #5: `O`・`A`とも未設定 / 空文字 → 401（AC-3）
- [デシジョンテーブル] 判定表 #6: `common_name`=`A`・`sub`="x" → 401（AC-3）
- [デシジョンテーブル] 判定表 #7: `common_name`が数値 → 401（AC-3）
- [代表値] `common_name`=`A`でOwner行なし → 401 / 照会失敗 → 500（AC-1）
- [代表値] `common_name`なし・emailがOwner → `credential: "owner"`（AC-2）
- [代表値] local / development（JWTなし）の戻り値が`credential: "owner"`（AC-2）

### api-agent-token.test.ts（実`api.ts` handler・Memory Store。既存`auth-service-token-api.test.ts`と同じmock構成）

- [代表値] GET 13本（`bootstrap` / `listIssues` / `getIssue` / `listProjects` / `listLabels` / `listCycles` / `listViews` / `listWorkflowStates` / `searchIssues` / `listRecent` / `listNotifications` / `currentBackgroundRun` / `getBackgroundRun`）をエージェント用トークンで呼ぶ → 全権トークンで呼んだ応答と同じstatus・body（`X-Orbit-Agent`なしでも200）（AC-4）
- [代表値] `POST /api/v1/issues`（`dueAt`なし＝TODO、Projectなし）＋`X-Orbit-Agent: hermes` → 201、Issueが`projectId: null`で作られ、persistが呼ばれる（AC-5）
- [代表値] `POST /api/v1/issues`（`dueAt`つき＋既存`labelIds`）→ 201、`dueAt`とLabelが付く（AC-5）
- [代表値] `POST /api/v1/issues`で存在しない`labelIds` → 全権トークンと同じ404（AC-5）
- [代表値] `PATCH /api/v1/issues/:id`で`statusId`を完了へ・`projectId` / `cycleId` / `parentId` / `title` / `descriptionJson` / `priority` / `estimate` / `dueAt` / `labelIds`をまとめて変更 → 200、全項目が反映（AC-5）
- [代表値] `PATCH`で古い`version` → 409 `ISSUE_VERSION_CONFLICT`、Activityなし（AC-5）
- [代表値] `POST /api/v1/issues/:id/notes` → 201、Noteが作られる（AC-5）
- [代表値] Run実行中（Lockあり）の`POST /api/v1/issues` → 423（全権トークンと同じ）（AC-5）
- [デシジョンテーブル] 拒否する更新系の表駆動（「許可するエンドポイント一覧」の403の行すべて。`postIssueAction`はarchive / restore / trash / 不正actionの4通り、`postProjectAction`はarchive / restore / deleteの3通り）→ 各403 `FORBIDDEN`、`persist`未呼び出し、Snapshot（`store.toSnapshot()`）が呼ぶ前と同一（Receipt・Activity・Outbox・業務データの増減なし）（AC-6）
- [代表値] 「消せない」: エージェント用トークンで`?action=trash`→403のあと、Issueは`deletedAt: null`のまま。`DELETE .../notes/:noteId`→403のあとNoteが残る（AC-6）
- [代表値] 「一括できない」: `POST /api/v1/issues/bulk`→403のあと、対象Issueの`version`が変わらない（AC-6）
- [代表値] 403はBodyを読まない: Bodyを壊れたJSONにしても400ではなく403（AC-6）
- [代表値] route inventory: `src/routes/api/v1/**`を走査して得たGET以外の（ファイル, メソッド）の集合が、テストの「許可3本＋拒否表」の和集合と一致する（ルート追加時にこのテストが落ち、表の更新を強制する）（AC-6）
- [同値分割] `X-Orbit-Agent`なし・空文字 → 400、`fieldErrors["X-Orbit-Agent"]`、Issueが作られない（AC-7）
- [同値分割] `X-Orbit-Agent: Hermes`（大文字）・`hermes bot`（空白）・`ヘルメス`（非ASCII）・`-hermes`（先頭記号）→ 400（AC-7）
- [代表値] 許可外の更新系＋`X-Orbit-Agent`なし → 400ではなく403（AC-7）
- [代表値] `X-Requested-With`なし＋エージェント用トークンの許可外更新系 → 400（既存の順番）（AC-7）
- [代表値] 作成・更新・メモ追加のActivityに`actorType: "user"`・`actorCredential: "agent_token"`・`claimedAgent: "hermes"`が付き、`GET /api/v1/issues/:id`の`activity`にも同じ値が出る（AC-8）
- [代表値] Cycle自動割当ONで、エージェント用トークンが`statusId`=Startedで作成 → `created`には申告名あり、`cycle.auto_assigned`（`system:automation`）にはなし（AC-8）
- [代表値] 同じ`idempotencyKey`で別の申告名（`grok`）を再送 → 同じ応答、Activityは1件のまま`claimedAgent: "hermes"`（AC-8）
- [代表値] 「全権トークンは今のまま」: 全権トークンで`X-Orbit-Agent: hermes`付きの作成・更新・メモ・bulk・trash → 今と同じ成功、Activityに`actorCredential` / `claimedAgent`のキーがない（AC-9）
- [代表値] ブラウザ（emailのJWT）で`X-Orbit-Agent`付きの作成 → Activityに2項目なし（AC-9）

### store-snapshot-compat.test.ts（追記）

- [代表値] encode: 申告名つきActivityが`after.__orbitActor`へ移り、Activity直下の2項目が消える（AC-10）
- [代表値] decode(encode(x)) が x と一致（`after`が`null`だった場合を含む）（AC-10）
- [代表値] 申告名なしのActivityはencode / decodeで変化しない（既存Snapshotとの一致）（AC-10）
- [同値分割] decode拒否: `version: 2` / `actorCredential: "owner"` / `claimedAgent: "Hermes"` / 余計なキー / Activity直下にも2項目あり → 読込拒否、`writeStoreSnapshot`未呼び出し（AC-10）
- [代表値] encode済みSnapshotのActivityは、旧版のキー集合（`id` / `userId` / `entityType` / `entityId` / `action` / `actorType` / `mutationKey` / `before` / `after` / `createdAt`）以外のキーを持たず、`after`のキーは旧版の秘密語フィルタ（`mutationkey` / `locktoken` / `admissiontoken` / `cookie` / `email`）に掛からない（AC-10。旧版の`activityViewSchema`が通す条件をリポジトリ内で固定する）
- [代表値] 実旧Store検証（コミットしない独立harness。[FIX-rollback-compatibility](../FIX-rollback-compatibility/service.md)と同じ方式）: `git worktree`で`e8d4b57`を展開し、新版でencodeしたSnapshotを旧`OrbitStore.fromSnapshot`→`getIssueDetail`→`issueDetailResponseSchema.parse`が成功する。旧Storeで同じIssueを`updateIssue`して`toSnapshot`→新版でdecode→申告名つきActivityが残り、旧版で増えたActivityには2項目がない。結果はPR本文とretroに証跡として残す（AC-10）
- [代表値] 公開APIに`__orbitActor`が出ない（D1 Session経由の`GET /api/v1/issues/:id`）（AC-10）

### scripts/orbit-api.test.mjs（追記・単体）

- [同値分割] `ORBIT_AGENT_NAME=hermes`の`POST` → `X-Orbit-Agent: hermes` / 同じ設定の`GET` → ヘッダーなし / 空文字・未設定の`PATCH` → ヘッダーなし（AC-13）

### contracts.test.ts（追記・単体）

- [境界値] `agentNameSchema`: 1文字`a` → OK / 32文字 → OK / 33文字 → NG / 空文字 → NG（AC-7）
- [同値分割] `agentNameSchema`: `hermes` / `orca-bot` / `grok_2` → OK、`Hermes` / `hermes.bot` / `_hermes` / `hermes bot` → NG（AC-7）
- [デシジョンテーブル] `activityViewSchema`: 2項目とも無し → OK / 両方あり → OK / 片方だけ → NG / `actorCredential: "owner"` → NG（AC-8）
- [代表値] `errorCodeSchema`が`FORBIDDEN`を受け、`ERROR_STATUS_BY_CODE.FORBIDDEN === 403`（AC-6）
