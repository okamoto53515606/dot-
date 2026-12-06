/**
 * @fileoverview Qwen Cloud（OpenAI 互換 API）で JSON を生成するクライアント。
 *
 * Qwen Cloud は OpenAI 互換 / Anthropic 互換 / DashScope の3プロトコルのみを提供し、
 * Gemini プロトコルは無い。そのため `@google/genai` は使えず、素の HTTP で呼び出す。
 *
 * 注意点（このモデル固有）:
 * - `response_format: json_schema` を送っても **スキーマは強制されない**
 *   （`json_object` 相当として扱われる）。出力の検証は呼び出し側で必須。
 * - メッセージに "JSON" を含めないと `json_object` 指定時に HTTP 400 になる。
 *   本実装は `json_schema` を送るため必須ではないが、プロンプト側にも JSON 仕様を明記している。
 * - thinking は**既定で有効**。有効なままだと推論トークン分だけ遅く高くつくので必ず無効化する。
 * - API キーはリージョンに紐づく。キーと Base URL のリージョンが違うと 401。
 *
 * サーバー専用モジュール。`QWEN_CLOUD_API_KEY` を参照するためクライアントから import しないこと。
 */

/** 使用するモデル。OpenAI 互換 API の `model` パラメータに渡す ID。 */
export const QWEN_MODEL = 'qwen4-35b-a3b';

/**
 * Pay-as-you-go キー（`sk-ws-`）用の既定エンドポイント。
 * 無料枠が適用されるのは **Singapore リージョン**のみ。
 * 東京など他リージョンを使う場合は `QWEN_BASE_URL` で上書きする（無料枠は付かない）。
 */
export const QWEN_DEFAULT_BASE_URL =
  'https://ap-southeast-1.maas.qwencloudapi.com/compatible-mode/v1';

/**
 * 生成には数十秒かかるため、undici 既定のヘッダ待ち（300 秒）より手前で切る。
 * 実測では 16x16 + SVG の生成に 14〜20 秒。
 */
const REQUEST_TIMEOUT_MS = 180_000;

export interface QwenJsonParams {
  prompt: string;
  /** `response_format.json_schema.name`。スキーマ名としてのみ使われる。 */
  schemaName: string;
  /** 標準 JSON Schema（小文字の `type`）。 */
  jsonSchema: Record<string, unknown>;
}

interface ChatCompletionResponse {
  choices?: Array<{
    message?: { content?: string | null };
    finish_reason?: string;
  }>;
}

/**
 * Qwen Cloud の OpenAI 互換エンドポイントで JSON 文字列を1回生成する。
 * 検証・リトライは呼び出し側（生成フロー）が行う。
 */
export async function generateJsonWithQwen({
  prompt,
  schemaName,
  jsonSchema,
}: QwenJsonParams): Promise<string> {
  const apiKey = process.env.QWEN_CLOUD_API_KEY;
  if (!apiKey) {
    throw new Error('QWEN_CLOUD_API_KEY is not set');
  }

  const baseUrl = (process.env.QWEN_BASE_URL || QWEN_DEFAULT_BASE_URL).replace(/\/+$/, '');
  const model = process.env.QWEN_MODEL || QWEN_MODEL;

  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model,
      messages: [{ role: 'user', content: prompt }],
      // 既定で有効なため明示的に無効化する（無効化しないと content が空になることがある）
      enable_thinking: false,
      response_format: {
        type: 'json_schema',
        json_schema: { name: schemaName, strict: true, schema: jsonSchema },
      },
    }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  const bodyText = await response.text();
  if (!response.ok) {
    // 状態コードとレスポンス本文の先頭だけを載せる（キーは含まれない）
    throw new Error(`Qwen API error: HTTP ${response.status} ${bodyText.slice(0, 500)}`);
  }

  let parsed: ChatCompletionResponse;
  try {
    parsed = JSON.parse(bodyText) as ChatCompletionResponse;
  } catch {
    throw new Error(`Qwen API returned non-JSON body: ${bodyText.slice(0, 200)}`);
  }

  const content = parsed.choices?.[0]?.message?.content;
  if (!content) {
    const finishReason = parsed.choices?.[0]?.finish_reason ?? 'unknown';
    throw new Error(`Empty response from Qwen (finish_reason=${finishReason})`);
  }

  return content;
}
