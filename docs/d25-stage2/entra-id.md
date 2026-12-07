# Entra ID（OpenID Connect）接続 設計・設定手順 v0.1

作成: 2026-12-08 / 状態: **実装・ローカル検証済み（実テナント未接続）**
対象: 5D EVM サーバ版（D25 第2段階）のサインイン。既存の Cloudflare Access モードとパスワードモードは維持する。

> 実テナントのクライアントID・シークレット・グループIDは、このリポジトリに書かない。環境変数／Secretで注入する。

---

## 1. 目的とスコープ

D25 第2段階の要件「Entra ID でサインインし、現場ごとの権限で原価の閲覧範囲を限定する」を満たすための認証を追加する。

| 項目                                               | v0.1                                               |
| -------------------------------------------------- | -------------------------------------------------- |
| 認可コードフロー + PKCE                            | 実装                                               |
| IDトークン検証（RS256・iss・aud・exp・nbf・nonce） | 実装                                               |
| state / nonce / セッションCookieの署名             | 実装                                               |
| グループ → アプリロール（admin / user）            | 実装                                               |
| 初回サインイン時の自動プロビジョニング             | 実装（`OIDC_AUTO_PROVISION=1` のときだけ）         |
| 現場ごとの役割                                     | 既存の `d25_site_members`（第2段階サーバ版）を使用 |
| 実テナントでのE2E                                  | **未実施**（テナント設定後に確認）                 |
| トークン更新（refresh）                            | 未実装（12時間のセッションで再ログイン）           |
| グループclaimの過剰取得                            | 未対応（必要なグループのみ割り当てる運用）         |

---

## 2. 認証フロー

```text
ブラウザ
  │ 1. GET /api/auth/oidc/login
  ▼
Worker ── state/nonce/PKCE(verifier) を署名Cookieに保存（10分）
  │ 2. 302 → Entra ID 認可エンドポイント（code_challenge=S256）
  ▼
Entra ID ── サインイン・同意
  │ 3. 302 → /api/auth/oidc/callback?code=...&state=...
  ▼
Worker ── state Cookie と照合
       ── code をトークンエンドポイントで交換（client_secret + code_verifier）
       ── IDトークン検証（JWKS / iss / aud / exp / nbf / nonce）
       ── email → app_users（無ければ autoProvision 時のみ作成）
  │ 4. セッションCookie（HMAC署名）を設定し 302 → `/`
  ▼
ブラウザ ── /api/me, /api/v2/*（Cookie認証）
```

- 認可エンドポイント・トークンエンドポイント・JWKSは `issuer` の discovery（`.well-known/openid-configuration`）から取得する。テストや特殊環境では `OIDC_AUTHORIZATION_ENDPOINT` / `OIDC_TOKEN_ENDPOINT` / `OIDC_JWKS_URI` で上書きできる。
- リダイレクト先は `OIDC_REDIRECT_URI` と完全一致させる（Entra の登録値と同じ）。
- `returnTo` は同一オリジンのパスのみ許可（オープンリダイレクト防止）。

---

## 3. 環境変数

| 変数                                                                    | 必須 | 説明                                                                                                                |
| ----------------------------------------------------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------- |
| `AUTH_MODE`                                                             | ○    | `oidc` で有効化（`access` / `password` は既存）                                                                     |
| `OIDC_ISSUER`                                                           | ○    | 例: `https://login.microsoftonline.com/<tenant-id>/v2.0`                                                            |
| `OIDC_CLIENT_ID`                                                        | ○    | Entra アプリのApplication (client) ID                                                                               |
| `OIDC_CLIENT_SECRET`                                                    | ○    | クライアントシークレット（**Secretで注入**）                                                                        |
| `OIDC_REDIRECT_URI`                                                     | ○    | 例: `https://evm-app.mirai-dx-platform.com/api/auth/oidc/callback`                                                  |
| `OIDC_SCOPES`                                                           |      | 既定 `openid profile email`。グループを使う場合は `GroupMember.Read.All` 等は不要（トークンのgroups claimで受ける） |
| `OIDC_AUTHORIZATION_ENDPOINT` / `OIDC_TOKEN_ENDPOINT` / `OIDC_JWKS_URI` |      | discovery を使わない場合の上書き（テスト用）                                                                        |
| `OIDC_GROUP_ADMIN`                                                      |      | 管理者グループのObject ID。含まれれば admin                                                                         |
| `OIDC_GROUP_USER`                                                       |      | 一般利用者グループのObject ID。含まれれば user                                                                      |
| `OIDC_AUTO_PROVISION`                                                   |      | `1` のとき、初回サインインで `app_users` を自動作成（既定は無効＝403）                                              |
| `SESSION_SECRET`                                                        | ○    | セッション/state CookieのHMAC鍵（16文字以上、32バイト乱数推奨）                                                     |

`APP_ENV` が `local` 以外のとき、Cookie に `Secure` を付与する。

---

## 4. Entra ID 側の設定手順（管理者向け）

1. Entra 管理センター → アプリの登録 → 新規登録。
   - 名前: `5D EVM（社内サーバ版）`
   - サポートされるアカウントの種類: 自社テナントのみ（シングルテナント）
2. 認証 → プラットフォームを追加 → **Web**。
   - リダイレクトURI: `https://<本番ホスト>/api/auth/oidc/callback`（Staging は別途登録）
   - フロントチャネルのログアウト: 任意
3. 証明書とシークレット → 新しいクライアントシークレット（有効期限を運用に合わせる）。
4. API のアクセス許可: `openid`、`profile`、`email`（Microsoft Graph の委任）を追加し、管理者の同意を行う。
5. トークン構成（任意）:
   - `groups` claim を IDトークンに含める（グループの割り当てが必要）。
   - グループが多すぎる場合は `groups` ではなくアプリロール（`roles`）を使う方式に切り替える（後続）。
6. エンタープライズアプリ → ユーザーとグループ → 利用者を割り当てる。
7. 値を Secret として配備環境に設定する（`OIDC_CLIENT_SECRET` など）。**リポジトリ・PR・ログに書かない。**

> Cloudflare Workers へ設定する場合の例（値は標準入力から渡し、引数に残さない）:
>
> ```bash
> printf '%s' "$OIDC_CLIENT_SECRET" | pnpm exec wrangler secret put OIDC_CLIENT_SECRET --name <worker-name>
> ```
>
> 本セッションの安全ゲートでは配備系コマンドを実行しない。手順のみ記載する。

---

## 5. ロールマッピング

1. IDトークンの `groups` に `OIDC_GROUP_ADMIN` が含まれる → `app_users.role = admin`（全現場の dx として扱う）
2. `OIDC_GROUP_USER` が含まれる → `user`
3. どちらも無い → `user`
4. `app_users` に存在しない場合:
   - `OIDC_AUTO_PROVISION=1`: 上記ロールで作成（`audit_log` に記録）
   - それ以外: ログイン画面へ戻し `?auth_error=not_provisioned` を表示（サーバは302）
5. 現場ごとの役割（`owner` / `site-staff` / `cost` / `dx` / `viewer`）は `d25_site_members` で別途管理する。

---

## 6. セキュリティ

| 対策                 | 内容                                                                                 |
| -------------------- | ------------------------------------------------------------------------------------ |
| PKCE                 | `code_verifier` 43〜128、`code_challenge = BASE64URL(SHA-256(verifier))`、`S256`     |
| state                | ランダム値。署名Cookie（HttpOnly / SameSite=Lax / Path=/api/auth/oidc / 10分）と照合 |
| nonce                | IDトークンの `nonce` と照合（リプレイ防止）                                          |
| IDトークン           | RS256のみ、JWKSのkid、iss、aud、exp、nbf（60秒許容）                                 |
| セッション           | HMAC-SHA256署名、12時間、HttpOnly・SameSite=Lax・Secure（local以外）                 |
| リダイレクト         | `OIDC_REDIRECT_URI` と完全一致。`returnTo` は同一オリジンのパスのみ                  |
| 自動プロビジョニング | 既定は無効。有効時もグループでロールを決め、監査ログに記録                           |
| 秘密情報             | クライアントシークレットは Secret。ログ・エラーに値を出さない                        |

### 5.1 コールバックのエラー表示

コールバックはブラウザ遷移のため、利用者が対処できるエラーは JSON ではなく
`/?auth_error=<code>` へ 302 で戻し、ログイン画面が日本語メッセージを表示する。
設定不備（503）のみ JSON を返す（画面ではなく運用者が確認するため）。

| code                               | 意味                                                      |
| ---------------------------------- | --------------------------------------------------------- |
| `oidc_denied`                      | IdP で同意が拒否された、または認証が中断された            |
| `state_invalid` / `state_mismatch` | state Cookie がない・改ざん・期限切れ・不一致             |
| `code_missing`                     | 認可コードがない                                          |
| `token_exchange_failed`            | トークン交換に失敗（設定・シークレット・PKCE 不一致など） |
| `id_token_invalid`                 | IDトークンの検証失敗（署名・aud・iss・nonce など）        |
| `not_provisioned`                  | アプリに未登録（`OIDC_AUTO_PROVISION` 無効時）            |
| `provision_failed`                 | 自動登録に失敗                                            |

既知の限界:

- トークン更新（refresh token）未実装。12時間で再サインイン。
- グループclaimが大きいテナントでは IDトークンが肥大する。必要ならアプリロール方式へ移行。
- 実テナントでのE2E（同意・グループclaim・ログアウト）は未確認。

---

## 7. テスト

- 単体: `tests/unit/oidc.test.ts`
  - IDトークンの正常系、aud/iss/exp/nbf/署名/alg/nonce の拒否
  - PKCE S256、state/returnTo の検証、セッションの改ざん・期限切れ
  - 認可URLのパラメータ
- 統合: `tests/integration/oidc.test.ts`（Fake IdP）
  - ログイン → callback → `/api/me` 200
  - 未登録ユーザー 403、autoProvision で作成＋ロール
  - state不一致 400、トークン交換失敗 400、パスワードログイン 404
- 既存の Access / パスワードモードのテストが通ること。

---

## 8. 残課題

1. 実テナントでのE2E（Staging の Worker に Secret を設定し、2名でサインイン）
2. アプリロール（`roles` claim）方式の検討（グループ数上限対策）
3. トークン更新・サイレント認証
4. ログアウトの完全性（Entra の end_session へのリダイレクト）
5. 監査: サインイン成功・失敗の記録（`audit_log` への追記）
6. 配備（本セッションの安全ゲート解除後）
