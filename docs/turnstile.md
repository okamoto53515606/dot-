# Cloudflare Turnstile（ボット対策）

`/api/generate` への自動アクセス（ボット・スクレイピング・API の無断利用）を抑止する仕組み。
Turnstile は reCAPTCHA のような画像パズルを基本的に出さず、ブラウザの挙動から人間かどうかを判定する。

- 実装: `src/lib/turnstile.ts`（サーバー検証） / `src/app/components/turnstile-widget.tsx`（ウィジェット）
- 検証失敗時は HTTP **403** を返し、Gemini は呼ばない

## 1. 前提（現状の構成）

| 項目 | 内容 |
| --- | --- |
| デプロイ先 | Cloud Run `dot-pixel-art`（`asia-northeast1` / project `okamo1-153103`） |
| 公開 URL | `https://dot.okamomedia.tokyo`（Cloud Run のドメインマッピング） |
| Cloudflare の関与 | **DNS のみ**（グレークラウド）。リクエストは Cloudflare のエッジを経由しない |
| Cloudflare プラン | Free |
| ウィジェット | 名前 `dot` / モード `Managed` / ホスト名は `dot.okamomedia.tokyo` のみ |
| Pre-clearance | 無効（理由は [10. Pre-clearance](#10-pre-clearanceセキュリティルールのスキップ)） |
| キーの置き場所 | サイトキー: ビルド時に JS へ埋め込み / シークレットキー: Cloud Run の環境変数 |

`dot-pixel-art-618998311123.asia-northeast1.run.app` も同じサービスを指すが、
ウィジェットのホスト名に登録していないため、**この URL では Turnstile が動かない**
（`110200 Domain not authorized` になり送信できない）。run.app も常用するなら
ホスト名に追加すること（[11. 前提が変わったとき](#11-前提が変わったときの要注意事項)）。

## 2. Google reCAPTCHA との違い

| 観点 | Cloudflare Turnstile | Google reCAPTCHA |
| --- | --- | --- |
| 無料枠 | **無料プランあり・チャレンジ（検証リクエスト）回数の上限なし** | Essentials は無料だが **1 万 assessments/月**まで（組織単位） |
| 超過時の課金 | 無料プランの範囲では発生しない | Premium: 1〜10,000 無料 / 10,001〜100,000 は月 $8 定額 / 100,000 超は 1,000 件あたり $1 |
| 導入に必要なもの | Cloudflare アカウントのみ（サイトを Cloudflare 経由にする必要は**ない**） | Google Cloud / reCAPTCHA コンソール |
| 見た目 | Managed は通常クリック不要。リスクが高い場合のみチェックボックスや追加チャレンジ | v2 は画像選択、v3/Enterprise はスコア |
| 判定材料 | proof-of-work / proof-of-space / ブラウザ API のプローブ等 | Google のリスク分析エンジン |
| 無料プランの制約 | ウィジェット最大 20 個、ホスト名 10 個/ウィジェット、分析 7 日、Cloudflare ロゴ表示、中国非対応 | Essentials は機能が限定的（Password/Account/SMS/Transaction defense なし） |
| アクセシビリティ | WCAG 2.2（Free プランは AA / Enterprise は AAA 表記） | — |

料金の出典: [Turnstile Plans](https://developers.cloudflare.com/turnstile/plans/) /
[reCAPTCHA 料金](https://cloud.google.com/recaptcha/pricing)（2026-12 時点）。

> 無料枠の数字は変更されうる。判断前に必ず上記の公式ページを確認すること。

## 3. 仕組み（シーケンス）

```mermaid
sequenceDiagram
    autonumber
    participant B as ブラウザ
    participant CF as Cloudflare (challenges.cloudflare.com)
    participant A as Next.js / Cloud Run
    participant G as Gemini API

    B->>CF: Turnstile スクリプト読み込み（render=explicit）
    CF-->>B: ウィジェット描画（sitekey）
    B->>CF: 非対話チャレンジ（リスクが高ければチェックボックス表示）
    CF-->>B: トークン発行（1 回限り・300 秒有効）
    B->>A: POST /api/generate {prompt, movement, turnstileToken}
    A->>CF: POST siteverify {secret, response=token}
    CF-->>A: success / error-codes
    alt 検証成功
        A->>G: ドット絵生成
        A-->>B: 200 生成結果
    else 検証失敗・トークン無し
        A-->>B: 403 TURNSTILE_FAILED（Gemini は呼ばない）
    end
```

実装上のポイント:

- トークンは **1 回限り有効・300 秒**。送信のたびに `turnstile.reset()` で再取得する
  （`turnstileResetKey` を親がインクリメントしてウィジェットに伝える）
- 検証は `AbortSignal.timeout(5_000)` で打ち切る
- Cloudflare 側の障害・タイムアウト時は **fail-open**（許可）にし、`[turnstile]` をログ出力する。
  正規ユーザーを締め出さないための判断
- `TURNSTILE_SECRET_KEY` が未設定なら検証自体をスキップする（ローカル開発用のフォールバック）

### サーバー側の応答

| 状況 | HTTP | `error.code` |
| --- | --- | --- |
| トークン無し | 403 | `TURNSTILE_FAILED` |
| トークン無効・期限切れ・再利用 | 403 | `TURNSTILE_FAILED` |
| `siteverify` へ到達できない | 200 系で続行（fail-open、ログのみ） | — |
| JSON として不正なボディ | 400 | `INVALID_JSON` |
| 入力モデレーションでブロック | 400 | `CONTENT_BLOCKED` |

## 4. 画面遷移がなくても判定できる理由

Turnstile は「ページ」ではなく **その場で走る JavaScript チャレンジ** で判定する。
そのため、このアプリのように画面遷移がない（フォーム 1 枚だけの）構成でも問題なく動作する。
ウィジェットを描画した瞬間から `challenges.cloudflare.com` の iframe 内で以下を実行・観測し、
スコア化した結果をトークンとして返す。

| 観測対象 | 内容 |
| --- | --- |
| proof-of-work | 計算パズルを解かせる（CPU コストを強い、大量実行を不利にする） |
| proof-of-space | メモリ割り当てを要求する |
| ブラウザ API のプローブ | WebGL / Canvas / Web Audio / WebGPU などの値が実機として整合しているか |
| 挙動 | マウス・タッチ・フォーカス・入力タイミング |
| 実行環境の整合性 | ヘッドレス特有の痕跡、CDP 接続、`navigator` の不自然さ、iframe の状態 |
| ネットワーク信号（Cloudflare 側） | IP レピュテーション、ASN、TLS/HTTP2 フィンガープリント、UA と挙動の一致 |

判定ロジックは Cloudflare 側にあり、アプリは結果（署名付きトークン）を受け取って
`siteverify` するだけ。Managed モードでは、リスクが低い訪問者は無操作のまま通過する。

### `/api/generate` をボットが投げにくい理由

```mermaid
flowchart LR
    A["ボットが直接 POST"] -->|"トークン無し"| R["403 TURNSTILE_FAILED<br/>Gemini は呼ばない"]
    B["実ブラウザでウィジェット通過"] --> T["トークン発行（署名付き）"]
    T -->|"1 回限り / 300 秒 / ドメイン・IP 紐付け"| V["siteverify で検証"]
    V -->|"成功"| G["Gemini 呼び出し"]
```

| 防御 | 効果 |
| --- | --- |
| トークン必須 | curl / Postman / 他サイトの JS からは 403。**課金対象の Gemini を呼ばせない** |
| 署名検証 | トークンは偽造できない（secret はサーバーのみ） |
| ドメイン紐付け | 別ドメインで発行したトークンは使えない |
| 1 回限り | 使い回し不可。実装側も送信のたびにリセットして取得し直す |
| 300 秒で失効 | 事前に溜めて一括送信できない |
| IP 紐付け | トークンの横流しができない |

結果として、ボットは **1 リクエストごとに実ブラウザ環境でチャレンジを通す**必要があり、
そのコストが抑止力になる。

> Turnstile はレート制限ではない。突破できるボット（実ブラウザ + 住宅用プロキシ、
> CAPTCHA 解決サービス）は存在し、通過後は解いた速度で投げられる。
> 悪用が増えた場合は IP 単位のレート制限の追加を検討する
> （[11. 前提が変わったとき](#11-前提が変わったときの要注意事項)）。

## 5. キーの発行手順

### 5-1. ウィジェットを追加する

![Turnstile widgets 一覧](./screenshot/turnstile_add_01.png)

[Cloudflare ダッシュボード](https://dash.cloudflare.com/) → 左メニューの **Turnstile** →
**Add widget manually** を押す。

> 「Set up with Spin」は AI コーディングエージェントにウィジェット作成〜サーバー実装まで
> 自動でやらせる機能。本リポジトリは実装済みなので **使わない**（二重実装になる）。

### 5-2. 名前・ホスト名・モードを設定する

![ウィジェット設定画面](./screenshot/turnstile_add_02.png)

| 項目 | 設定値 | 注意点 |
| --- | --- | --- |
| Widget name | `dot` | 任意。ダッシュボードでの識別用 |
| Hostnames | `dot.okamomedia.tokyo` | **実際にアクセスされるドメインを正確に**。最大 10 個。`localhost` は登録しても開発では使えない（[6. ローカル開発](#6-ローカル開発)） |
| Widget Mode | `Managed` | 通常はクリック不要。リスクの高い訪問者だけ追加チャレンジ |

「Skip future security rule challenges for verified visitors」（Pre-clearance）は **オフ**のまま。

### 5-3. キーを取得する

![Site key と Secret key](./screenshot/turnstile_add_03.png)

- **Site key** → `NEXT_PUBLIC_TURNSTILE_SITE_KEY`（ブラウザに公開される値）
- **Secret key** → `TURNSTILE_SECRET_KEY`（**サーバー専用。絶対にクライアントへ出さない**）

> 画面の注記どおり、キーは後からダッシュボードで再表示できる。
> とはいえ Secret key はパスワード相当。`.env` は `.gitignore` 済み（`.env*`）で、
> リポジトリやスクリーンショットに載せないこと（本ドキュメントの画像はマスク済み）。

## 6. ローカル開発

本番のキーは `localhost` では動作しない（ホスト名未登録のため `110200 Domain not authorized`）。
そのため **`.env.development.local`**（`npm run dev` 時のみ `.env` より優先・gitignore 対象）で
公式テストキーに差し替える。

```
NEXT_PUBLIC_TURNSTILE_SITE_KEY=1x00000000000000000000AA
TURNSTILE_SECRET_KEY=1x0000000000000000000000000000000AA
```

| テスト用 Secret key | 挙動 |
| --- | --- |
| `1x0000000000000000000000000000000AA` | 常に成功 |
| `2x0000000000000000000000000000000AA` | 常に失敗（403 の確認用） |
| `3x0000000000000000000000000000000AA` | トークンが既に使用済みとして失敗 |

`.env` は本番用の実キーのまま（`./deploy.sh` は `.env` しか読まない）。
両方とも未設定にすれば、ウィジェット非表示・検証なしで従来どおり動作する。

## 7. 環境変数とデプロイ（Cloud Run）

| 変数名 | 用途 | 渡し方 |
| --- | --- | --- |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | ウィジェット描画 | Cloud Build の `--build-arg`（`next build` 時に JS へ埋め込まれる） |
| `TURNSTILE_SECRET_KEY` | `siteverify` | Cloud Run の環境変数（`--set-env-vars`） |

**サイトキーはビルド時に埋め込まれるため、Cloud Run の実行時環境変数では反映されない。**
変更したら必ず再ビルド（`./deploy.sh`）が必要。

`.env` に 2 つを書いて `./deploy.sh` を実行すれば、振り分けは自動。

```bash
NEXT_PUBLIC_TURNSTILE_SITE_KEY=0x...
TURNSTILE_SECRET_KEY=0x...
./deploy.sh
```

`deploy.sh` はシークレットキーだけが設定されている場合にエラーで停止する
（ウィジェットが出ないまま全リクエスト 403 になる事故を防ぐため）。

手動でコマンドを叩く場合:

```bash
gcloud builds submit --config=cloudbuild.yaml \
  --project=okamo1-153103 --region=asia-northeast1 \
  --substitutions=_IMAGE_TAG=<タグ>,_NEXT_PUBLIC_TURNSTILE_SITE_KEY=<Site key>

gcloud run deploy dot-pixel-art \
  --image=<タグ> --region=asia-northeast1 --project=okamo1-153103 \
  --set-env-vars="QWEN_CLOUD_API_KEY=***,AI_PROVIDER=qwen,TYPESAFE_API_KEY=***,TURNSTILE_SECRET_KEY=<Secret key>"
```

シークレットキーを Secret Manager に移す場合は `--set-env-vars` の代わりに
`--set-secrets="TURNSTILE_SECRET_KEY=TURNSTILE_SECRET_KEY:latest"` を使う。

## 8. 動作確認

```bash
# トークン無し → 403 TURNSTILE_FAILED
curl -i -X POST https://dot.okamomedia.tokyo/api/generate \
  -H 'Content-Type: application/json' \
  -d '{"prompt":"テスト","movement":"walking"}'

# シークレットキーの有効性（invalid-input-response が返ればキー自体は有効）
curl -s -X POST https://challenges.cloudflare.com/turnstile/v0/siteverify \
  -d "secret=${TURNSTILE_SECRET_KEY}" -d "response=XXXX.DUMMY.TOKEN.XXXX"
```

ブラウザで `https://dot.okamomedia.tokyo` を開くと、フォーム下部にウィジェットが表示される。
通過すると「成功しました！」に変わり、そのまま送信できる。

![本番ドメインでの Turnstile 通過（成功しました）](./screenshot/dot.png)

自動化ブラウザ（Playwright 等）ではチャレンジを通過できずトークンが発行されないことがある
（= Turnstile が機能している状態）。

## 9. 分析（Challenge outcomes）

Cloudflare ダッシュボード → **Turnstile** → ウィジェット `dot` → **Analytics** で、
チャレンジの発行数と結果を確認できる。Free プランの保持期間は **最大 7 日**。

![Turnstile Analytics（Challenge outcomes）](./screenshot/turnstile_report_01.png)

| 指標 | 意味 |
| --- | --- |
| Challenges issued | ウィジェットがチャレンジを発行した回数 |
| Challenges solved / unsolved | 通過した回数 / 通過しなかった回数 |
| Likely human / Likely bot | Cloudflare が推定した訪問者の内訳（%） |

読み方の目安:

- **unsolved が増える** → ボットの試行、または正規ユーザーの失敗（ウィジェット設定ミス、
  拡張機能・広告ブロッカーによるスクリプト遮断など）。急増したら [8. 動作確認](#8-動作確認) の
  手順で実ブラウザから通るか確認する
- **likely bot が増える** → 攻撃の兆候。ただしヘッドレスブラウザでの動作確認や
  自動テストもここに計上されるため、検証直後は数字が偏る
- この画面の数値は `/api/generate` の成功数**ではない**。チャレンジを通過しても送信しなかった
  ケースを含むため、生成回数は Cloud Run / Gemini 側のログやクォータで見る

> 上のスクリーンショットはデプロイ直後の検証時点（Last 24 hours）のもの。
> 13 issued / 9 solved / 4 unsolved、likely human 69.23% / likely bot 30.77%。
> 自動操作ブラウザでの確認分が unsolved に含まれる。

## 10. Pre-clearance（セキュリティルールのスキップ）

**無効のまま運用する。**

- Pre-clearance は「Cloudflare のプロキシ（オレンジクラウド）経由で配信されているサイト」でのみ機能する。
  本サイトは Cloud Run のドメインマッピングで公開しており、Cloudflare は DNS のみ
  （応答ヘッダは `server: Google Frontend`、`cf-ray` なし）なので効果がない
- 本アプリの防御は**リクエストごとの `siteverify`** で完結しており、Pre-clearance の有無に関係なく検証される。
  Pre-clearance が影響するのは Cloudflare の WAF / Managed Challenge だけ

将来、独自ドメインを Cloudflare にプロキシして配信し、かつ同じゾーンで WAF の
Managed Challenge を使う場合は、二重チャレンジを避けるために有効化を検討する。
ただし Challenge Passage（既定 30 分）の間はセキュリティルールを素通りする点はトレードオフ。

## 11. 前提が変わったときの要注意事項

| 前提 | 変わった場合に起きること / 対応 |
| --- | --- |
| ホスト名は `dot.okamomedia.tokyo` のみ | 別ドメインや `*.run.app` でも公開する → そのホスト名を追加しないと `110200` で送信不可。追加はウィジェット側の設定のみでよく、再ビルドは不要 |
| サイトキーはビルド時に埋め込み | サイトキーを変更する → **再ビルド必須**（`./deploy.sh`）。`gcloud run services update` だけでは反映されない |
| シークレットキーは Cloud Run の環境変数 | Cloudflare 側でキーをローテーションする → `.env` を更新して `./deploy.sh`（シークレットだけなら `--update-env-vars` でも可） |
| Cloudflare 障害時は fail-open | 停止を許容できない要件になる → `src/lib/turnstile.ts` の catch を fail-closed に変更（正規ユーザーも弾かれる点に注意） |
| Cloudflare の無料プラン | ウィジェット 20 個 / ホスト名 10 個 / 分析 7 日を超える要件が出る → Enterprise を検討 |
| Turnstile はレート制限ではない | 連打・大量アクセスが問題になる → 別途レート制限が必要（Cloud Run は `max-instances: 1`、将来的には Cloud Armor / Redis 等）。1 リクエスト 1 トークンだが、人間が解けば繰り返せる |
| ウィジェットは `Managed` | さらに摩擦を減らしたい → `Non-interactive` / `Invisible` に変更（失敗時の UX は悪化しうる） |
| サイトは Cloudflare 非経由 | Cloudflare プロキシを噛ませる → SSL/TLS モードを `Full (strict)` にする、Google マネージド証明書の検証に注意。Pre-clearance が意味を持つようになる |
| `.env.development.local` でテストキー | 開発中も本番同等の挙動を確認したい → Cloudflare のホスト名に開発用ドメインを追加し、そのドメイン経由で確認する（`localhost` は不可） |

## 参考

- [Cloudflare Turnstile ドキュメント](https://developers.cloudflare.com/turnstile/)
- [Plans（無料枠・上限）](https://developers.cloudflare.com/turnstile/plans/)
- [クライアント側エラーコード](https://developers.cloudflare.com/turnstile/troubleshooting/client-side-errors/error-codes/)
