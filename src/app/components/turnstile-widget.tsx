'use client';

import { useEffect, useRef } from 'react';

/**
 * @fileoverview Cloudflare Turnstile ウィジェット（クライアント専用）。
 *
 * 公式スクリプトを明示レンダリングモード（?render=explicit）で読み込み、
 * マウント時に turnstile.render() を呼びます。
 * 外部ライブラリは使わず、スクリプトの二重読み込みはモジュールスコープで抑止します。
 */

/** スクリプトの読み込み完了をまたいで共有する Promise（複数コンポーネントでの二重読み込み防止） */
let turnstileScriptPromise: Promise<TurnstileApi> | null = null;

export const TURNSTILE_SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

type TurnstileRenderOptions = {
  sitekey: string;
  theme?: 'light' | 'dark' | 'auto';
  size?: 'normal' | 'compact' | 'flexible';
  language?: string;
  callback?: (token: string) => void;
  'expired-callback'?: () => void;
  'error-callback'?: (errorCode: string) => void;
  'timeout-callback'?: () => void;
};

type TurnstileApi = {
  render: (container: HTMLElement, options: TurnstileRenderOptions) => string | undefined;
  reset: (widgetId?: string) => void;
  remove: (widgetId?: string) => void;
};

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

function loadTurnstileScript(): Promise<TurnstileApi> {
  if (window.turnstile) {
    return Promise.resolve(window.turnstile);
  }
  if (turnstileScriptPromise) {
    return turnstileScriptPromise;
  }

  turnstileScriptPromise = new Promise<TurnstileApi>((resolve, reject) => {
    const existingScript = document.querySelector<HTMLScriptElement>('script[data-turnstile="true"]');
    const script = existingScript ?? document.createElement('script');

    const handleLoad = () => {
      if (window.turnstile) {
        resolve(window.turnstile);
        return;
      }
      turnstileScriptPromise = null;
      reject(new Error('Turnstile スクリプトは読み込まれましたが API が公開されていません。'));
    };
    const handleError = () => {
      turnstileScriptPromise = null;
      reject(new Error('Turnstile スクリプトの読み込みに失敗しました。'));
    };

    script.addEventListener('load', handleLoad, { once: true });
    script.addEventListener('error', handleError, { once: true });

    if (!existingScript) {
      script.src = TURNSTILE_SCRIPT_SRC;
      script.async = true;
      script.defer = true;
      script.dataset.turnstile = 'true';
      document.head.appendChild(script);
    }
  });

  return turnstileScriptPromise;
}

type TurnstileWidgetProps = {
  /**
   * Cloudflare で発行したサイトキー。
   * 未設定（undefined）の場合はウィジェットを描画せず、検証も行いません。
   */
  siteKey?: string;
  /** 検証成功時にトークン、失効・エラー時に null を受け取ります */
  onToken: (token: string | null) => void;
  /** この値が変わるたびにウィジェットをリセット（トークンは使い捨てのため） */
  resetKey?: number;
  className?: string;
};

export default function TurnstileWidget({ siteKey, onToken, resetKey = 0, className }: TurnstileWidgetProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const widgetIdRef = useRef<string | null>(null);

  // コールバックの参照が毎回変わっても render をやり直さないよう、ref 経由で最新を参照する
  const onTokenRef = useRef(onToken);
  useEffect(() => {
    onTokenRef.current = onToken;
  }, [onToken]);

  useEffect(() => {
    if (!siteKey) {
      return;
    }
    const container = containerRef.current;
    if (!container) {
      return;
    }

    let cancelled = false;

    loadTurnstileScript()
      .then((turnstile) => {
        if (cancelled) {
          return;
        }
        // React StrictMode の二重実行などでウィジェットが重複しないようにする
        container.replaceChildren();
        const widgetId = turnstile.render(container, {
          sitekey: siteKey,
          theme: 'auto',
          language: 'ja',
          callback: (token) => onTokenRef.current(token),
          'expired-callback': () => onTokenRef.current(null),
          'error-callback': () => onTokenRef.current(null),
          'timeout-callback': () => onTokenRef.current(null),
        });
        widgetIdRef.current = widgetId ?? null;
      })
      .catch((error: unknown) => {
        console.error('[turnstile]', error);
        onTokenRef.current(null);
      });

    return () => {
      cancelled = true;
      const widgetId = widgetIdRef.current;
      if (widgetId && window.turnstile) {
        window.turnstile.remove(widgetId);
      }
      widgetIdRef.current = null;
    };
  }, [siteKey]);

  // resetKey が進んだらチャレンジをやり直す
  useEffect(() => {
    if (resetKey === 0) {
      return;
    }
    const widgetId = widgetIdRef.current;
    if (widgetId && window.turnstile) {
      window.turnstile.reset(widgetId);
    }
    onTokenRef.current(null);
  }, [resetKey]);

  if (!siteKey) {
    return null;
  }

  return <div ref={containerRef} className={className} />;
}
