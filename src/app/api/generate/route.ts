import { NextResponse } from 'next/server';
import { generatePixelArtData } from '@/ai/flows/generate-pixel-art-data';
import { ModerationBlockedError, isModerationBlockedError } from '@/lib/moderation';
import { verifyTurnstileToken } from '@/lib/turnstile';
import type { PixelArtInput } from '@/lib/types';

/**
 * @swagger
 * /api/generate:
 *   post:
 *     summary: Generates pixel art data based on a user prompt.
 *     description: This endpoint receives a user's prompt and generates pixel art data (a pixel map, color palette, and SVG string) with the configured AI provider (Qwen Cloud by default).
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               prompt:
 *                 type: string
 *                 description: The user's instruction for the pixel art design (e.g., 'a cat wearing sunglasses').
 *               movement:
 *                 type: string
 *                 description: The movement pattern for the pixel art (e.g., 'move up and down').
 *               turnstileToken:
 *                 type: string
 *                 description: Cloudflare Turnstile のウィジェットが発行するトークン。TURNSTILE_SECRET_KEY が設定されている環境では必須。
 *     responses:
 *       200:
 *         description: Successfully generated pixel art data.
 *       400:
 *         description: Invalid input provided by the user.
 *       403:
 *         description: ボット対策（Cloudflare Turnstile）の検証に失敗しました。
 *       500:
 *         description: Internal server error with detailed error information.
 */
/**
 * 捕捉した値（unknown）からレスポンス表示用の情報を安全に取り出す。
 * Error / ZodError 以外が throw されても例外を投げない。
 */
function toErrorInfo(error: unknown): { message?: string; stack?: string; details?: unknown } {
  if (typeof error !== 'object' || error === null) {
    return {};
  }
  const { message, stack, details } = error as {
    message?: unknown;
    stack?: unknown;
    details?: unknown;
  };
  return {
    message: typeof message === 'string' ? message : undefined,
    stack: typeof stack === 'string' ? stack : undefined,
    details,
  };
}

export async function POST(request: Request) {
  try {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        { error: { code: 'INVALID_JSON', message: 'リクエストボディがJSONとして解釈できません。' } },
        { status: 400 }
      );
    }

    const { turnstileToken, ...input } = (body ?? {}) as {
      turnstileToken?: unknown;
      [key: string]: unknown;
    };

    // ボット対策（Cloudflare Turnstile）。
    // TURNSTILE_SECRET_KEY が未設定の環境では検証はスキップされます。
    const turnstile = await verifyTurnstileToken(
      typeof turnstileToken === 'string' ? turnstileToken : undefined
    );
    if (!turnstile.ok) {
      const message =
        turnstile.reason === 'missing-token'
          ? 'ボット判定が完了していません。ページを再読み込みしてお試しください。'
          : 'ボット判定に失敗しました。ページを再読み込みしてお試しください。';
      console.warn('[API /api/generate] Turnstile verification failed:', turnstile.reason, turnstile.errorCodes);
      return NextResponse.json(
        { error: { code: 'TURNSTILE_FAILED', message } },
        { status: 403 }
      );
    }

    // AI 呼び出し（既定は Qwen Cloud）。入力スキーマの検証は generatePixelArtData 内で行う。
    const result = await generatePixelArtData(input as PixelArtInput);

    // 成功した結果を返します。
    return NextResponse.json(result);

  } catch (e: unknown) {
    // エラー発生時は、詳細な情報をログに出力します。
    console.error('[API /api/generate] Error:', e);

    // 入力モデレーションによるブロックは、利用者側の入力の問題なので 400 を返します。
    const blocked = isModerationBlockedError(e);
    const { message, stack, details } = toErrorInfo(e);

    const status = blocked || message?.includes('Invalid input') || message?.includes('Schema validation failed') ? 400 : 500;

    //【ご要望の修正】
    // フロントエンドでのデバッグを容易にするため、エラーオブジェクトの
    // message, stack, details を含む詳細な情報をレスポンスとして返します。
    return NextResponse.json(
      {
        error: {
          code: blocked ? ModerationBlockedError.code : undefined,
          message: message || 'An unknown error occurred.',
          stack,
          details, // ZodErrorなどの詳細情報が含まれる場合があります
        },
      },
      { status }
    );
  }
}
