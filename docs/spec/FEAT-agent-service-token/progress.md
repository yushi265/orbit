# FEAT-agent-service-token 進行状態（progress）

> **揮発物**。AI-DLC の中断 → 再開用スナップショット。契約は [index.md](./index.md)（AC はそこが正本）。**機能完了時（Gate 3 承認 / merge 前）に除去**する。

## Stage 宣言（Gate 1 で承認）

> **リスクティア**: Tier 1（判定根拠: Cloudflare Accessの認証/認可〔`src/server/auth.ts`・`withOwner`の権限判定〕と、レイヤー間インターフェース〔`src/shared/contracts/errors.ts`・`issue-detail.ts`〕・外部公開API〔`/api/v1`〕に触れる。`tier-triggers.json`の`auth-boundary` / `api-contract`が発火）。
> **Gate 2 委任**: なし

| Stage | 区分 | 実行/スキップ | 理由 |
|-------|------|--------------|------|
| 0+1 Stage 宣言＋要件整理 | 🔒必須 | 実行 | yukiの決定7項目（Orca item 95）を要件の源泉とする |
| 2 spec 作成 | 🔓条件付き | 実行 | Tier 1 のため省略不可 |
| 3+4 TDD（RED→GREEN→REFACTOR） | 🔒必須 | 実行 | 常時 |
| 5 静的解析・フォーマッター | 🔒必須 | 実行 | 常時 |
| 6 セルフレビュー | 🔒必須 | 実行 | 常時 |
| 8 成果提示＋コミットゲート | 🔒必須 | 実行 | 常時 |

## ゲート承認状態

- [x] Gate 1 要件＋Stage 宣言 承認（2026-11-29 yuki）
- [x] Gate 2 spec 承認（2026-11-29 yuki。Q1: 作成時のProject指定は許す / Q2: 申告名なし・形式違反は400 / Q3: スクリプト・スキル対応は当初「入れない」→ 同日に訂正して「この PR に別コミットで入れる」）
- [x] codekb 差分追記済み（`docs/ai-dlc/codekb/shared.md`の外部botの項）
- [ ] Gate 3 コミット対象 承認

## 現在位置

- 現 Stage: 8 成果提示（T1〜T7 実装済み・品質ゲート pass。PR でCodex・reviewerのレビュー待ち）
- 次の一手: レビュー指摘への対応。マージ前に本ファイルを除去する。

## 証跡

- RED→GREEN: T1〜T6 は各テストを先に書いて失敗を確認してから実装した（contracts・auth-agent-token・api-agent-token・store-snapshot-compat・activity-actor・detail-views-polish）。D1 Session経由の2本は codec 実装後に追加した結合の確認。
- AC-10 の実旧Store検証: `git worktree`で`e8d4b57`を展開し、コミットしない vitest harness で「新版encode → 旧`OrbitStore.fromSnapshot` → `getIssueDetail` → 旧`issueDetailResponseSchema.parse`成功 → 旧`updateIssue` → 旧encode → 新版decodeで申告名3件が残り、旧版のActivityには2項目なし」を確認。対照として、退避せずActivity直下に2項目を置くと旧版のschemaで落ちることも確認した。

## 実装タスク計画（順序付き）

- [x] T1 [service] AC-6,AC-7,AC-8 依存:なし — 共有契約: `FORBIDDEN`・`agentNameSchema`・`activityViewSchema`の2項目（contracts.test.ts）
- [x] T2 [service] AC-1,AC-2,AC-3 依存:T1 — `resolveOwner`の判定表と`OwnerContext.credential`（auth-agent-token.test.ts）
- [x] T3 [service] AC-4,AC-5,AC-6,AC-7 依存:T2 — `withOwner`の権限判定・申告名検証・3handlerの`agentWritable`（api-agent-token.test.ts・route inventory）
- [x] T4 [service] AC-8,AC-9 依存:T3 — Store methodの`actor`引数とActivityへの記録・`isSnapshot`検証
- [x] T5 [service] AC-10 依存:T4 — `store-snapshot-compat`の`__orbitActor`と実`e8d4b57` Storeでの往復確認
- [x] T6 [ui] AC-11 依存:T4 — 変更履歴に「エージェント（申告: …）」を表示
- [x] T7 [service] AC-12 依存:T3 — `docs/external-api.md`・`docs/deployment.md`・codekb の更新
- [x] T8 [service] AC-13 依存:T3 — `scripts/orbit-api.mjs`の`ORBIT_AGENT_NAME`→`X-Orbit-Agent`と`orbit-api`スキル（別コミット。yukiのQ3訂正による追加）

## デプロイ後のyuki作業

[service.md](./service.md) の「デプロイ後のyuki作業」を参照（Service Token発行 → Access の Service Auth policy に追加 → `ACCESS_AGENT_SERVICE_TOKEN_CLIENT_ID`登録 → 動作確認 → エージェントへ配布）。

## リンク

- 契約（AC はここが正本）: [index.md](./index.md)
- レイヤー: [service.md](./service.md) / [ui.md](./ui.md)
