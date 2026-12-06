# 生成 AI（Qwen Cloud）

ドット絵データの生成に使うテキスト生成 AI の設計。実装は `src/ai/qwen.ts`（API 呼び出し）と
`src/ai/generate-json.ts`（プロバイダ切替）、`src/ai/flows/generate-pixel-art-data.ts`（プロンプト・検証・リトライ）。

## 前提

| 項目 | 値 |
|---|---|
| プロバイダ | Qwen Cloud（Alibaba Cloud 系、Singapore 法人運営） |
| モデル ID | `qwen4-35b-a3b`（MoE 35B / アクティブ約 3B、2026-12 リリース） |
| プロトコル | OpenAI 互換（`/compatible-mode/v1`）。Gemini / Anthropic 互換は不可 |
| Base URL | `https://ap-southeast-1.maas.qwencloudapi.com/compatible-mode/v1`（Singapore） |
| 認証 | `QWEN_CLOUD_API_KEY`（`sk-ws-` で始まる従量課金キー）。**キーのリージョンと Base URL は一致必須** |
| 課金 | 従量課金・後払い（月末または累積 $1,000 でカード引き落とし）。前払いチャージ不要 |
| 無料枠 | Singapore の新規アカウントにモデルごと 100 万トークン / 90 日。他リージョンと Batch は対象外 |
| 環境変数での切替 | `AI_PROVIDER`（`qwen` 既定 / `gemini`）、`QWEN_BASE_URL`、`QWEN_MODEL` で上書き可 |

## 呼び出し

`@google/genai` は Gemini プロトコル専用のため、Qwen では使えない。素の `fetch` で
`POST /chat/completions` を叩く（依存パッケージの追加なし）。

ボディで必ず指定するもの:

- `enable_thinking: false` … **thinking は既定で有効**。有効なままだと推論トークンを出力として
  消費し、遅く・高くつく。実測では `max_tokens: 64` で content が空になった
- `response_format: { type: 'json_schema', json_schema: { name, strict: true, schema } }`
- `max_tokens` は**指定しない**（出力 JSON が途中で切れるとパース不能になる）

## 出力の検証とリトライ

このモデルは `json_schema` を受け付ける（HTTP 200）が、**スキーマは強制されない**
（`json_object` 相当として扱われる）。そのため出力は必ずアプリ側で検証する。

`generatePixelArtData` は次の順で検証し、失敗したら**問題点をプロンプトに添えて 1 回だけ再生成**する
（`MAX_ATTEMPTS = 2`）。2 回とも失敗した場合は `Schema validation failed` を投げ、API は 400 を返す。

1. JSON としてパースできるか
2. `PixelArtDataSchema`（Zod）— キーの存在と型
3. `findPixelArtIssues` — スキーマで表現できない制約
   - `pixelMap` が 16 行 × 各行 16 要素（`src/lib/code-templates.ts` の描画が 16 固定のため必須）
   - `palette[0]` が `'transparent'`、以降が `#RGB` / `#RRGGBB` / `#RRGGBBAA`
   - `pixelMap` の最大値が `palette` の範囲内
   - `svgString` が `<svg` で始まる（コードフェンスや前置き文が無い）
   - `description` が空でない

プロンプト側にも「16 行 × 16 要素」「4 キーだけの JSON」「前後に説明文を付けない」を明記している。
`json_object` 互換として扱われた場合に備え、メッセージに `JSON` の語も含めている
（`json_object` 指定時にこの語が無いと HTTP 400）。

## 実測値（2026-12-06、本番と同じ 16x16 + SVG プロンプト）

| 項目 | 値 |
|---|---|
| レイテンシ | 約 14 秒（thinking off） |
| トークン | 入力 約 450 / 出力 約 4,900 |
| 1 生成あたりのコスト | 約 $0.0018（入力 $0.06/M、出力 $0.36/M） |
| 無料枠で賄える生成数 | 約 185 回 |
| 出力検証 | Zod 通過・16×16・SVG 正常 |

参考: Gemini 3.1 Flash-Lite（入力 $0.25/M、出力 $1.50/M）では 1 生成あたり約 $0.0075 で、
Qwen は約 4 分の 1。

## Gemini へのフォールバック

`src/ai/generate-json.ts` は `AI_PROVIDER=gemini` で `@google/genai` 経由の呼び出しに切り替わる。
標準 JSON Schema を `toGeminiSchema` で Gemini 形式へ変換して渡す（`additionalProperties` など
Gemini が知らないキーは落とす）。

ただし Cloud Run には `GOOGLE_GENAI_API_KEY` を置いていないため、**本番で切り替えても動かない**。
ロールバックは取得キーを再設定したうえで `AI_PROVIDER=gemini` にするか、コミットを revert する。

## 前提が変わったときの要注意事項

| 前提 | 崩れた場合に変わること |
|---|---|
| モデルが `json_schema` を強制しない | 強制するモデル（`qwen4-max` / Qwen3.8 系 / Qwen3.7 系）へ替えると、`findPixelArtIssues` のリトライは通常発火しなくなる。プロンプトの JSON 仕様は残してよい |
| 16×16 固定 | グリッドを可変にするなら `GRID_SIZE`、`code-templates.ts` の `gridSize`、プロンプトの記述を同時に変える |
| Singapore の無料枠を使う | 東京など他リージョンへ移すと無料枠は消え、1 トークン目から課金。`QWEN_BASE_URL` と**同じリージョンで作ったキー**が必要（不一致は 401） |
| thinking を切って使う | thinking を有効にすると reasoning トークン分だけ遅く高くつく。出力上限に達すると content が空になる |
| Cloud Run のタイムアウト 300 秒 | 遅いモデルへ替えると 2 回試行（約 40 秒）で足りなくなる可能性。`--timeout` と `MAX_ATTEMPTS` を見直す |
