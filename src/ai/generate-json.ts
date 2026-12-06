/**
 * @fileoverview テキスト生成プロバイダの切替層。
 *
 * `AI_PROVIDER` で Qwen（既定）と Gemini を切り替える。標準の JSON Schema を1つ受け取り、
 * 各プロバイダの形式へ変換して呼び出す。
 *
 * - qwen: Qwen Cloud の OpenAI 互換 API（本番の既定）
 * - gemini: @google/genai。`GOOGLE_GENAI_API_KEY` が無い環境では呼べないため、
 *   実質ローカルでの比較・ロールバック用。
 *
 * サーバー専用モジュール。
 */

import { Type } from '@google/genai';
import { GEMINI_MODEL, getGenAI } from './google-genai';
import { generateJsonWithQwen } from './qwen';

export type AiProvider = 'qwen' | 'gemini';

/** 既定は qwen。Cloud Run では `GOOGLE_GENAI_API_KEY` を持たないため。 */
export function getAiProvider(): AiProvider {
  const raw = (process.env.AI_PROVIDER || 'qwen').trim().toLowerCase();
  return raw === 'gemini' ? 'gemini' : 'qwen';
}

export interface JsonGenerationParams {
  prompt: string;
  /** スキーマ名（Qwen の `response_format.json_schema.name`）。 */
  schemaName: string;
  /** 標準 JSON Schema（小文字の `type` を使う）。 */
  jsonSchema: Record<string, unknown>;
}

/**
 * 標準 JSON Schema を @google/genai の `Schema` 形式へ変換する。
 * `additionalProperties` など Gemini が知らないキーは落とす（未知キーはエラーになるため）。
 */
function toGeminiSchema(node: unknown): Record<string, unknown> {
  if (typeof node !== 'object' || node === null) {
    return {};
  }
  const src = node as Record<string, unknown>;
  const out: Record<string, unknown> = {};

  if (typeof src.type === 'string') {
    // 標準 JSON Schema は小文字（"object"）、Gemini は Type 列挙（"OBJECT"）
    out.type = src.type.toUpperCase() as Type;
  }
  if (typeof src.description === 'string') {
    out.description = src.description;
  }
  if (Array.isArray(src.required)) {
    out.required = src.required;
  }
  if (Array.isArray(src.enum)) {
    out.enum = src.enum;
  }
  if (src.items !== undefined) {
    out.items = toGeminiSchema(src.items);
  }
  if (typeof src.properties === 'object' && src.properties !== null) {
    const properties: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(src.properties as Record<string, unknown>)) {
      properties[key] = toGeminiSchema(value);
    }
    out.properties = properties;
  }
  return out;
}

/**
 * 指定プロバイダで JSON 文字列を1回生成する。
 * 返り値の `text` は JSON とは限らない（モデル次第）ため、呼び出し側でパース・検証する。
 */
export async function generateJsonObject(
  params: JsonGenerationParams
): Promise<{ provider: AiProvider; text: string }> {
  const provider = getAiProvider();

  if (provider === 'gemini') {
    const response = await getGenAI().models.generateContent({
      model: GEMINI_MODEL,
      contents: params.prompt,
      config: {
        responseMimeType: 'application/json',
        responseSchema: toGeminiSchema(params.jsonSchema),
      },
    });
    const text = response.text;
    if (!text) {
      throw new Error('Empty response from Gemini');
    }
    return { provider, text };
  }

  const text = await generateJsonWithQwen(params);
  return { provider, text };
}
