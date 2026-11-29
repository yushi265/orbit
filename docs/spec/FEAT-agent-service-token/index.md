# FEAT-agent-service-token: エージェント用の制限付きService Token

## 概要

外部エージェント（Orcaのbot・grok・hermesなど）がTODOとタスクをorbitへ寄せられるように、Cloudflare AccessのService Tokenをもう1本「エージェント用」として受け付ける。このトークンでできるのは、全GETと、Issueの作成・1件更新・メモ追加だけ。ほかの更新系はすべて`403 FORBIDDEN`で断る。エージェントの操作はActivityに「エージェント用トークンでの操作」と「申告されたエージェント名」を残し、Issue詳細の変更履歴に表示する。

## 対象範囲

- 対象レイヤー:
  - service（認証の見分け・権限・申告名・Activity記録・共有契約・ロールバック互換）: [service.md](./service.md)
  - ui（Issue詳細の変更履歴に申告名を出す）: [ui.md](./ui.md)
  - data: 変更なし（Activityは`store_snapshots`のJSONに入っていて、D1 migrationは不要。根拠は「判断根拠」節）
- 対象ドメイン: `auth`（Access Service Token）、Issue Activity、`docs/external-api.md`
- 対象外（やらないこと）:
  - 全権トークン（`ACCESS_SERVICE_TOKEN_CLIENT_ID`）とブラウザログインの挙動変更。Activityの表示も含めて今のまま。
  - エージェントごとのService Token（1本を共有する。yukiの決定）。申告名の検証（できない前提）。
  - エージェント用トークン向けの新しいendpoint。既存の`/api/v1`だけを使う。
  - agent-hub（mini上のMCP）の実装。
  - Outbox・通知・日次ダイジェストメールへの申告名の反映。
  - D1の正規化テーブル`activity_events`の変更（本番コードから参照されていない）。
  - 403の記録・監視・レート制限。
  - Cloudflare Access側の設定変更（手順を文書にし、デプロイ後にyukiがダッシュボードで行う）。

## ユニット計画

単一ユニット（service → ui の順で縦に実装する）。

## 受け入れ基準（AC）

- [ ] **AC-1**: production で、検証済みJWTの`common_name`が`ACCESS_AGENT_SERVICE_TOKEN_CLIENT_ID`と一致し、かつ`sub`が空文字のとき、`resolveOwner`はOwner本人（`OWNER_USER_ID` / `OWNER_EMAIL`）の`OwnerContext`を`credential: "agent_token"`付きで返す。Owner行の照合は全権トークンと同じく行う。
- [ ] **AC-2**: `common_name`が`ACCESS_SERVICE_TOKEN_CLIENT_ID`と一致するJWT（全権トークン）と、`common_name`を持たない人間ログインのJWTは、従来と同じ判定で`credential: "owner"`になり、全APIの挙動・応答・Activityが今と同じである。
- [ ] **AC-3**: `common_name`を持つJWTで、どちらのClient IDとも一致しない・両方未設定・`sub`が空文字でない・2つのSecretが同じ値のときは`401 AUTH_REQUIRED`を返し、DBを照会しない。
- [ ] **AC-4**: エージェント用トークンでは、`/api/v1`のGET（HEAD・OPTIONSを含む）はすべて全権トークンと同じ応答を返す。
- [ ] **AC-5**: エージェント用トークンでは、更新系のうち`POST /api/v1/issues`、`PATCH /api/v1/issues/:issueId`、`POST /api/v1/issues/:issueId/notes`の3つだけが、全権トークンと同じ入力検証・結果（201/200/400/404/409/423）になる。
- [ ] **AC-6**: エージェント用トークンでは、AC-5の3つ以外の更新系（アーカイブ・復元・ゴミ箱・削除・一括変更・並べ替え・Relation・Noteの編集/削除・Project/Label/Cycle/View/ステータス/設定/通知既読/Recent/Maintenance Run）は`403 FORBIDDEN`（`{ error: { code: "FORBIDDEN", message, requestId } }`）を返し、Body・Idempotency-Keyを読まず、Snapshotを保存せず、Receipt・Activity・Outboxを残さない。
- [ ] **AC-7**: エージェント用トークンの更新系（AC-5の3つ）は`X-Orbit-Agent`ヘッダーが必須で、値は`^[a-z0-9][a-z0-9_-]{0,31}$`（1〜32文字）。欠けている・空・形式違反のときは`400 VALIDATION_ERROR`（`fieldErrors: { "X-Orbit-Agent": [...] }`）を返し、何も保存しない。403の対象（AC-6）には先に403を返す。GETではこのヘッダーを見ない。
- [ ] **AC-8**: エージェント用トークンで成功した作成・更新・メモ追加のActivity（`created` / `updated` / `note.created`）は、`actorType: "user"`のまま`actorCredential: "agent_token"`と`claimedAgent: <ヘッダーの値>`を持ち、`GET /api/v1/issues/:issueId`の`activity`にも同じ2項目が出る。同じ操作から派生する`cycle.auto_assigned`（`system:automation`）には付けない。
- [ ] **AC-9**: 全権トークン・ブラウザ操作のActivityは`actorCredential` / `claimedAgent`を持たない。`X-Orbit-Agent`ヘッダーを付けて送っても無視する。
- [ ] **AC-10**: D1へ保存するSnapshotでは`actorCredential` / `claimedAgent`をActivityの`after.__orbitActor`へ移し、読み込み時に元へ戻す。この形式のSnapshotを、この機能を入れる前の版（`e8d4b57`）のStoreが読み込め、そのIssue詳細が`200`を返し、旧版で編集して保存した後に新版へ戻しても申告名が残る。壊れた・未知versionの`__orbitActor`はSession読込を拒否し、D1を上書きしない。
- [ ] **AC-11**: Issue詳細の変更履歴で、`actorCredential: "agent_token"`のActivityは操作名の下に「エージェント（申告: <claimedAgent>）」を表示する。それ以外のActivityの表示は今と同じ。
- [ ] **AC-12**: `docs/external-api.md`にエージェント用トークンの節（ヘッダー、できること・できないことの表、403/400の例、初期設定と無効化の手順）を足し、`docs/deployment.md`のSecret一覧に`ACCESS_AGENT_SERVICE_TOKEN_CLIENT_ID`（任意）を追記する。`docs/ai-dlc/codekb/shared.md`の外部botの項を更新する。
- [ ] **AC-13**: `scripts/orbit-api.mjs`は、環境変数`ORBIT_AGENT_NAME`が空でなければ更新系（GET・HEAD以外）に`X-Orbit-Agent: <ORBIT_AGENT_NAME>`を付ける。GET・HEADには付けず、未設定・空文字なら今と同じヘッダーのまま。`orbit-api`スキルに`ORBIT_AGENT_NAME`と、エージェント用トークンでは403になる操作があることを書く。

## アーキテクチャ / レイヤー間フロー

```
agent ──CF-Access-Client-Id/Secret（エージェント用）+ X-Orbit-Agent: hermes──▶ Cloudflare Access（Service Auth policy）
                                         │ Cf-Access-Jwt-Assertion（common_name=エージェント用Client ID, sub=""）
                                         ▼
withOwner ── X-Requested-With検査（既存・400）
   │
   ├─ resolveOwner ── jwtVerify（既存）→ common_name照合
   │      ├ = ACCESS_SERVICE_TOKEN_CLIENT_ID        → credential "owner"（今と同じ）
   │      ├ = ACCESS_AGENT_SERVICE_TOKEN_CLIENT_ID  → credential "agent_token"
   │      └ それ以外 / 両Secretが同値               → 401
   │
   ├─ credential "agent_token" かつ 更新系
   │      ├ handlerが agentWritable を宣言していない → 403 FORBIDDEN（Store未オープン）
   │      └ X-Orbit-Agent 検証 → 不正なら 400
   │
   ├─ openStoreSession → handler({ owner, actor, requestId })
   │      └ store.createIssue / updateIssue / createIssueNote(..., actor)
   │             └ recordActivity(..., actorCredential, claimedAgent)
   │
   └─ persist → encodeStoreSnapshot（claimedAgent等を after.__orbitActor へ）→ D1 CAS
GET /api/v1/issues/:id ← decodeStoreSnapshot（after.__orbitActor を元へ）← D1
   └ activity[].actorCredential / claimedAgent → UI「エージェント（申告: hermes）」
```

## エラー・ログ方針（横断サマリ）

| シナリオ | service | 表示層の挙動 |
|---|---|---|
| どのClient IDとも一致しない / 両Secretが同値 | 401 AUTH_REQUIRED「認証情報を確認できません。」 | —（エージェントのみ） |
| エージェント用トークンで許可外の更新系 | 403 FORBIDDEN「エージェント用トークンではこの操作はできません。」 | —（エージェントのみ） |
| エージェント用トークンの更新系で`X-Orbit-Agent`が欠落・不正 | 400 VALIDATION_ERROR（`fieldErrors["X-Orbit-Agent"]`） | — |
| `X-Requested-With`なしの更新系 | 400 VALIDATION_ERROR（既存。403より先） | — |
| D1上の`__orbitActor`が壊れている・未知version | Session読込を拒否（既存codecと同じ固定Error→500）。D1を上書きしない | 既存の読込エラー表示 |

ログは追加しない（既存の`ServiceError`と同じくレスポンスだけ）。申告名は個人情報ではないが、Errorメッセージには入れない。

## テスト戦略

| AC | 単体 | レイヤー内結合 |
|----|------|--------------|
| AC-1 | — | `auth-agent-token.test.ts`（jose mock + D1 stub） |
| AC-2 | — | `auth-agent-token.test.ts`＋既存`auth-service-token*.test.ts` / `auth.test.ts` / `auth-owner-boundary.test.ts`がgreen（`OwnerContext.credential`が必須項目になるため、`resolveOwner`の戻り値を`toEqual`で固定している期待値と、`resolveOwner`を差し替えるテストのOwner fixtureに`credential: "owner"`を足すだけで、ほかの期待値は変えない） |
| AC-3 | — | `auth-agent-token.test.ts`（デシジョンテーブル） |
| AC-4 | — | `api-agent-token.test.ts`（GET全13本の表駆動） |
| AC-5 | — | `api-agent-token.test.ts`（3本の正常系・代表的な異常系） |
| AC-6 | — | `api-agent-token.test.ts`（拒否する全更新系の表駆動＋route inventory） |
| AC-7 | `agentNameSchema`（同値分割・境界値） | `api-agent-token.test.ts`（欠落・不正・403優先） |
| AC-8 | — | `api-agent-token.test.ts`（Activity・Issue詳細） |
| AC-9 | — | `api-agent-token.test.ts`（全権トークン＋ヘッダー） |
| AC-10 | `store-snapshot-compat`の`__orbitActor` encode/decode・旧版キー集合の固定 | `store-snapshot-compat.test.ts`（D1 Session経由）＋実`e8d4b57` Storeでの読込・編集往復（コミットしない独立harness・証跡はPR本文） |
| AC-11 | `activityActorLabel` | `OrbitApp`のIssue詳細表示（既存UIテストの流儀） |
| AC-12 | — | —（文書） |
| AC-13 | `scripts/orbit-api.test.mjs`（同値分割: 設定あり更新系 / 設定ありGET / 空文字 / 未設定） | — |

ケース詳細は[service.md](./service.md)・[ui.md](./ui.md)の「テストケース」節。

## 既存実装との関係（再利用 / 差分 / 衝突）

- 再利用: `resolveOwner`のJWT検証（`jwtVerify`・JWKS cache・issuer/audience）と`sub === ""`の判定、`findOwnedUser`、`withOwner`のCSRFガード、既存`/api/v1`のhandlerとZod契約、`recordActivity`のmutationKey重複排除、`store-snapshot-compat`のD1境界codec（`decodeStoreSnapshot` / `encodeStoreSnapshot`）。
- 差分:
  - `OwnerContext`に`credential: "owner" | "agent_token"`を足す。
  - `withOwner`に第4引数`access?: { agentWritable?: true }`を足し、エージェント用トークンの更新系は宣言があるhandlerだけ通す（既定は拒否）。
  - `ErrorCode`（`src/server/errors.ts`・`src/shared/contracts/errors.ts`）に`FORBIDDEN`（403）を足す。
  - `ActivityEvent` / `activityViewSchema` / `ActivityViewModel`に任意項目`actorCredential` / `claimedAgent`を足す。
  - `store-snapshot-compat`にActivityの`__orbitActor`変換を足す。
- 衝突（調べて分かった罠）:
  - **旧版のIssue詳細はActivityの余計な項目で500になる**。旧版の`getIssueDetail`はActivityから`mutationKey`だけ除いた残り全部を`issueDetailResponseSchema`（`activityViewSchema`は`z.strictObject`）に通すので、Activity recordに`claimedAgent`などを直接足してD1へ保存すると、ロールバック後にそのIssueの詳細が`500`になる。旧版がそのまま通せる`after`（`z.record`）の中へD1境界で退避する（AC-10）。
  - 旧版の`isSnapshot`はActivityの`actorType`を`user` / `system:manual-run` / `system:automation`に限るので、`actorType`に新しい値を入れると旧版がSnapshot全体を読めなくなる。だから`actorType`は変えない。
  - Memory Storeは1プロセスで共有されるsingletonなので、「今のリクエストの操作者」をStoreのインスタンスに持たせない。Store methodの引数で渡す。

## 実装に効く制約

- Client Secretは今と同じくWorkerへ渡さない・保存しない。Client IDはSecretとして登録し、リポジトリへ書かない。
- 全権トークン・ブラウザログイン・local/developmentモードの挙動を変えない（既存テストを変更なしでgreenに保つ）。
- 拒否は既定にする。新しい更新系endpointを足したら、明示的に`agentWritable`を宣言しない限りエージェントは403になる。
- 公開APIとUIに`__orbitActor`を出さない（D1境界だけに存在する）。
- 申告名は検証できない。ドキュメント・画面・型名で「申告」であることを明示し、認可の判断には使わない。

## 判断根拠 / 未決事項

### リスクティア

**Tier 1**。risk-tiers.md の Tier 1 行のうち「Cloudflare Accessの認証/認可」（`src/server/auth.ts`の`resolveOwner`と`withOwner`の権限判定）と「レイヤー間インターフェース（共有API契約・Zodスキーマ）」（`src/shared/contracts/errors.ts`の`FORBIDDEN`、`src/shared/contracts/issue-detail.ts`の`activityViewSchema`）、「外部公開API」（`/api/v1`のエージェント向け挙動）に該当する。`tier-triggers.json`とも突合し、`auth-boundary`（`src/server/**`の`Access|JWT|require`）と`api-contract`（`src/shared/**`）が発火する。D1 migrationは作らないので`db-schema`は発火しない。

### 設計判断

- **見分けはJWTの`common_name`**: Service Token認証のJWTは`email`を持たず、`common_name`=Client ID・`sub`=空文字になる（既存`auth.ts`の実装と[FEAT-external-api-token](../FEAT-external-api-token/index.md)の確認済み事項）。全権トークンと同じ分岐に、2本目のClient ID照合を足すだけにする。新しいSecret名は`ACCESS_AGENT_SERVICE_TOKEN_CLIENT_ID`（既存名と並べて読めて、「AGENT」で用途が分かる）。却下: 独自のBearer Token（Access Bypassが必要になり、秘密値の比較・保管をWorkerが持つ）、申告ヘッダーで権限を変える（検証できない値で認可しない）。
- **2つのSecretが同じ値なら401**: どちらの権限で通すか決められない設定ミスなので、黙ってどちらかに倒さず、Service Token経由を全部止めて気付けるようにする。却下: 権限の小さいエージェント扱いに倒す（全権トークンが黙って403だらけになり、原因が分かりにくい）。
- **許可はhandlerが宣言する（既定は拒否）**: URLパターンの許可表だと、`/issues/bulk`と`/issues/:issueId`の取り違えや、ルート追加時の漏れが起きる。handler関数（`createIssue` / `updateIssue` / `createIssueNote`）だけが`withOwner(..., { agentWritable: true })`を渡し、`postIssueAction`（archive・restore・trash）やほかの全handlerは何も渡さないので403になる。GETは`withOwner`が一律に通す。
- **403はStoreを開く前に返す**: Body・Idempotency-Keyを読まず、Receiptも作らない。同じキーで全権トークンからやり直したときに干渉しない。CSRFの`X-Requested-With`（400）は今の順番どおり先に見る（既存の契約を崩さない）。
- **申告名がない・形がおかしいときは400で拒否**: 「不明」で記録すると、どのエージェントが書いたか分からないActivityが黙って溜まり、申告させる意味がなくなる。エージェントは決まったヘッダーを付けるだけで済み、付け忘れは最初の1回で気付ける。GETは何も記録しないので要求しない（読むだけのスクリプトを無駄に壊さない）。形式は小文字英数字と`-` `_`で1〜32文字に絞り、表記揺れ（`Hermes` / `hermes`）を防ぐ。大文字は小文字へ直さず400にする（揺れを黙って吸収すると、送る側の設定が直らない）。
- **記録は`actorType`を変えず項目を足す**: 旧版の`isSnapshot`が`actorType`の値を3つに限るので、新しい値はロールバック時にSnapshot全体を読めなくする。`actorType: "user"`のまま`actorCredential: "agent_token"`（どの資格情報で来たか＝検証済み）と`claimedAgent`（名前＝未検証の申告）を分けて持ち、検証済みの事実と申告を混ぜない。
- **D1では`after.__orbitActor`へ退避する**: 上の「衝突」のとおり、Activityに直接項目を足すと旧版のIssue詳細が500になる。旧版の`activityViewSchema.after`は`z.record`で、`mutationkey`などの秘密語を含まないキーなら通り、旧Storeは`after`をそのまま保持して保存する。既存codecの「D1境界だけで互換形式にし、domain・API・UIには出さない」方式に揃える。旧版の画面は`after`を表示しないので申告名は見えないが、壊れず、新版へ戻すと表示が戻る。却下: Snapshotの最上位に別コレクションを置く（旧版が保存するたびに消える）、`after`へ常に入れてcodecを使わない（APIの`after`が変更内容と操作者の混在になり、UIも`after`の中を覗くことになる）。
- **D1 migrationは不要**: Activityは`store_snapshots`の1行JSON（`OrbitStoreSnapshot.activities`）として保存されている（`src/server/store-session.ts`・`src/db/repositories/store-snapshot.ts`）。正規化テーブル`activity_events`（`actor_type`のCHECK制約・`actor_id`列あり）は`src/db/schema.ts`とschemaテスト以外から参照されていないので、触らない。
- **Store methodに`actor`引数を足す**: Memory Storeがsingletonなので、インスタンスに「今の操作者」を持つと並行リクエストで混ざる。`createIssue` / `updateIssue` / `createIssueNote`の最後に任意引数`actor`を足し、既定値はOwner（今と同じ）。Run・bulk・Maintenanceの内部呼び出しは引数を渡さないので変わらない。

### yukiの決定（2026-11-29、spec承認時）

- **Q1（作成時のProject指定）**: 許す。`POST /api/v1/issues`は既存の契約どおり`projectId` / `cycleId` / `parentId`を指定でき、指定しなければInbox。ドキュメントでは「指定しなければInbox」と案内する。
- **Q2（申告名がないときは拒否）**: 申告名が欠けている・形式が違う更新系は`400 VALIDATION_ERROR`で拒否する。形式は小文字英数字・`-`・`_`の1〜32文字。
- **Q3（スクリプト対応の時期）**: `scripts/orbit-api.mjs`と`orbit-api`スキルの`X-Orbit-Agent`対応はこのPRに入れる（別コミット）。環境変数`ORBIT_AGENT_NAME`から付ける（AC-13）。最初の回答は「入れない」だったが、yukiが訂正した。
