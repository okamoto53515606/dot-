/**
 * @fileoverview Cloudflare Turnstile（ボット対策）のサーバー側検証。
 *
 * - シークレットキー（TURNSTILE_SECRET_KEY）が未設定の場合、検証は行わずスキップします。
 *   ローカル開発でトークン無しでも動作させるためのフォールバックです。
 * - 本番でボット対策を有効にする場合は、クライアント用のサイトキー
 *   （NEXT_PUBLIC_TURNSTILE_SITE_KEY）とシークレットキーを「両方」設定してください。
 *   シークレットキーのみ設定すると、ウィジェットが表示されない環境で
 *   すべてのリクエストが拒否されます。
 */

const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

/** Cloudflare 側の応答遅延でリクエストが固まらないようにするための上限（ミリ秒） */
const VERIFY_TIMEOUT_MS = 5_000;

export type TurnstileVerifyResult =
  | { ok: true; skipped: boolean }
  | { ok: false; reason: 'missing-token' | 'invalid-token' | 'verification-failed'; errorCodes?: string[] };

/** サーバー側で Turnstile を強制するかどうか（シークレットキーの有無で決まる） */
export function isTurnstileEnabled(): boolean {
  return Boolean(process.env.TURNSTILE_SECRET_KEY);
}

/**
 * Turnstile のトークンを Cloudflare に問い合わせて検証します。
 *
 * @param token クライアントのウィジェットが発行したトークン（使い捨て・有効期限あり）
 */
export async function verifyTurnstileToken(token: string | undefined): Promise<TurnstileVerifyResult> {
  const secret = process.env.TURNSTILE_SECRET_KEY;

  // 未設定時のスキップは「設定漏れ」に気づけなくなるため、起動後は警告を出しておく扱いにする
  if (!secret) {
    return { ok: true, skipped: true };
  }

  if (!token) {
    return { ok: false, reason: 'missing-token' };
  }

  try {
    const body = new URLSearchParams({ secret, response: token });
    const response = await fetch(SITEVERIFY_URL, {
      method: 'POST',
      body,
      cache: 'no-store',
      signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS),
    });

    if (!response.ok) {
      console.error(`[turnstile] siteverify が HTTP ${response.status} を返しました。`);
      return { ok: false, reason: 'verification-failed' };
    }

    const data = (await response.json()) as { success?: boolean; 'error-codes'?: string[] };
    if (data.success === true) {
      return { ok: true, skipped: false };
    }

    // timeout-or-duplicate / invalid-input-response などはここに来る
    return { ok: false, reason: 'invalid-token', errorCodes: data['error-codes'] };
  } catch (error) {
    // ネットワーク断・タイムアウト時は「安全側（拒否）」には倒さず、
    // 一時的な障害で正規ユーザーを締め出さないよう許可しつつログを残す。
    console.error('[turnstile] 検証リクエストに失敗したためスキップします:', error);
    return { ok: true, skipped: true };
  }
}
