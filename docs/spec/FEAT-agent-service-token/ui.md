# FEAT-agent-service-token: ui 詳細設計

## 担保 AC（[index.md](./index.md) の AC からの引用）

- **AC-11**: Issue詳細の変更履歴で、`actorCredential: "agent_token"`のActivityは操作名の下に「エージェント（申告: <claimedAgent>）」を表示する。それ以外のActivityの表示は今と同じ。

## このレイヤーが公開する契約（外部インターフェース）

| 操作 | 名前 / パス | 入出力・型・制約 | 認証・アクセス制御 | 用途 |
|------|------------|-----------------|-------------------|------|
| 変更 | `ActivityViewModel`（`src/shared/view-models.ts`） | 任意項目`actorCredential?: "agent_token"`・`claimedAgent?: string`を追加（値の正本は[service.md](./service.md)の`activityViewSchema`） | — | Issue詳細の`activity[]` |
| 追加 | `activityActorLabel(event)`（`src/components/OrbitApp.tsx`、`activityTitle`の隣） | `actorCredential === "agent_token"`かつ`claimedAgent`が文字列なら`"エージェント（申告: <claimedAgent>）"`、それ以外は`null` | — | 表示文言の決定 |

画面パス・ルーティング・呼び出すAPIは変えない（既存の`GET /api/v1/issues/:issueId`の`activity`を読むだけ）。

## このレイヤーが依存する下位の契約（呼び出す相手）

- `GET /api/v1/issues/:issueId`の`activity[]`（[service.md](./service.md)の「記録のデータ形」）。

## 実装配置

- `src/shared/view-models.ts`: `ActivityViewModel`の2項目。
- `src/components/OrbitApp.tsx`: `activityActorLabel`を追加し、変更履歴の`.activity-item`内、`<strong>{activityTitle(event)}</strong>`と日付の間に、ラベルがあるときだけ`<span className="activity-actor">…</span>`を出す。
- `src/styles.css`: `.activity-actor`は既存`.activity-item span`のスタイル（muted・小さめ）をそのまま使う。新しい色・トークンは足さない。
- テスト: `src/components/activity-actor.test.ts`（新規・単体）、`src/components/detail-views-polish.test.ts`の流儀でIssue詳細の描画を確認する（追記）。

## UI/UX 方針（表示層が関与する場合のみ）

- **画面フロー / 導線**: 変更なし。Issue詳細の「変更履歴」セクションだけ。
- **主要操作とフィードバック**: 操作は増えない。表示のみ。
- **状態設計（出し分け）**:
  - エージェント用トークンのActivity: 1行目＝操作名（今と同じ`activityTitle`）、2行目＝「エージェント（申告: hermes）」、3行目＝日時。
  - それ以外（ブラウザ・全権トークン・Automation）: 今と同じ2行（操作名・日時）。DOMも変えない。
  - 空（0件）・ローディング・エラー: 今と同じ。
- **文言の方針**: 「申告」を必ず付け、名前が検証されていないことを読み手に伝える。名前はそのまま表示し、翻訳や大文字化はしない（React のテキストとして出すのでエスケープされる。名前の形式はserviceが`[a-z0-9_-]`に絞っている）。
- **既存デザインシステムとの整合**: 既存の`.activity-item span`の見た目を使い、アイコン・バッジ・色は足さない（Rule of Three を満たさない新部品を作らない）。

### レスポンシブ / アクセシビリティ（表示層は必須・空通過禁止）

- 対象端末はスマホ・PC（既存のIssue詳細と同じ）。変更履歴は1カラムの縦並びのままで、ブレークポイントごとの出し分けはしない。2行目は長くても32文字の名前なので折り返しは既存の`flex-direction: column`に任せる。
- テキストのみで情報を伝える（色やアイコンだけに頼らない）。文字色は既存`.activity-item span`と同じで、a11y-contrastテストの対象色から外れない。
- スクリーンリーダーでは操作名→「エージェント（申告: hermes）」→日時の順に読まれる（DOM順＝表示順）。

## 異常系挙動

| シナリオ | 本レイヤーの挙動（エラーコード・レスポンス／表示・ログ） |
|---|---|
| `actorCredential`はあるが`claimedAgent`がない（APIの契約上は起きない） | ラベルを出さない（`null`）。画面を壊さない |
| 古いAPI（ロールバック中）が2項目を返さない | 今と同じ表示（ラベルなし） |
| Issue詳細の取得失敗 | 既存のエラー表示のまま |

## テストケース（技法注記付き）

- [デシジョンテーブル] `activityActorLabel`: `actorCredential: "agent_token"`＋`claimedAgent: "hermes"` → `"エージェント（申告: hermes）"` / 2項目なし → `null` / `actorCredential`のみ → `null` / `actorType: "system:automation"`（2項目なし）→ `null`（AC-11）
- [代表値] Issue詳細の描画: エージェントのActivityを含む`activity`で、該当`.activity-item`に`.activity-actor`が1つあり文言が「エージェント（申告: hermes）」、ほかの`.activity-item`には`.activity-actor`がない（AC-11）
- [代表値] 既存の`activityTitle`の結果（`Automation` / action名）が変わらない（既存テストが変更なしでgreen）（AC-11）
