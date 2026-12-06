#!/bin/bash
set -e

# ============================================================
# dot-pixel-art Cloud Run デプロイスクリプト（東京リージョン）
# ============================================================

PROJECT="okamo1-153103"
REGION="asia-northeast1"
SERVICE="dot-pixel-art"
REPO="dot-pixel-art-images"
IMAGE_TAG="asia-northeast1-docker.pkg.dev/${PROJECT}/${REPO}/${SERVICE}:v1"

# .env から各 API キーを読み取る
if [ -f .env ]; then
  export $(grep -v '^#' .env | xargs)
fi

if [ -z "$QWEN_CLOUD_API_KEY" ]; then
  echo "エラー: .env に QWEN_CLOUD_API_KEY が設定されていません"
  exit 1
fi

# --set-env-vars は既存の環境変数を丸ごと置き換える。
# ここに列挙しない変数（旧 GOOGLE_GENAI_API_KEY など）は Cloud Run から削除される。
ENV_VARS="AI_PROVIDER=qwen,QWEN_CLOUD_API_KEY=${QWEN_CLOUD_API_KEY}"

# 既定は Singapore（無料枠の対象リージョン）。東京などへ切り替えるときだけ .env で上書きする。
if [ -n "$QWEN_BASE_URL" ]; then
  ENV_VARS="${ENV_VARS},QWEN_BASE_URL=${QWEN_BASE_URL}"
fi
if [ -n "$QWEN_MODEL" ]; then
  ENV_VARS="${ENV_VARS},QWEN_MODEL=${QWEN_MODEL}"
fi

if [ -z "$TYPESAFE_API_KEY" ]; then
  echo "警告: .env に TYPESAFE_API_KEY が設定されていません"
  echo "      -> 入力モデレーション（jev）は本番で無効になります（fail-open）"
else
  ENV_VARS="${ENV_VARS},TYPESAFE_API_KEY=${TYPESAFE_API_KEY}"
fi

if [ -n "$GOOGLE_GENAI_API_KEY" ]; then
  echo "情報: GOOGLE_GENAI_API_KEY は Cloud Run へ送りません（このデプロイで削除されます）"
fi

# --- Cloudflare Turnstile（ボット対策） ---------------------------------
# サイトキーは next build 時に JS へ埋め込まれるため、Cloud Build の
# --build-arg として渡す（Cloud Run の実行時 env では間に合わない）
TURNSTILE_SITE_KEY="${NEXT_PUBLIC_TURNSTILE_SITE_KEY:-}"

if [ -n "$TURNSTILE_SECRET_KEY" ]; then
  ENV_VARS="${ENV_VARS},TURNSTILE_SECRET_KEY=${TURNSTILE_SECRET_KEY}"
fi

if [ -n "$TURNSTILE_SECRET_KEY" ] && [ -z "$TURNSTILE_SITE_KEY" ]; then
  echo "エラー: TURNSTILE_SECRET_KEY だけが設定されています"
  echo "      -> サイトキーが無いとウィジェットが出ず、全リクエストが 403 になります"
  echo "      -> .env に NEXT_PUBLIC_TURNSTILE_SITE_KEY も設定してください"
  exit 1
fi

if [ -z "$TURNSTILE_SECRET_KEY" ] && [ -n "$TURNSTILE_SITE_KEY" ]; then
  echo "警告: サイトキーのみ設定されています（サーバー側の検証は行われません）"
fi

echo "========================================"
echo "  ドット絵アニメジェネレータ デプロイ"
echo "  プロジェクト: ${PROJECT}"
echo "  リージョン:   ${REGION}"
echo "========================================"

# Step 1: Artifact Registry 作成（初回のみ、既存ならスキップ）
echo ""
echo "[1/3] Artifact Registry を確認..."
if gcloud artifacts repositories describe ${REPO} \
  --location=${REGION} \
  --project=${PROJECT} > /dev/null 2>&1; then
  echo "  -> 既存のリポジトリを使用します"
else
  echo "  -> リポジトリを作成します..."
  gcloud artifacts repositories create ${REPO} \
    --repository-format=docker \
    --location=${REGION} \
    --project=${PROJECT}
  echo "  -> 作成完了"
fi

# Step 2: Cloud Build でビルド
echo ""
echo "[2/3] コンテナイメージをビルド..."
gcloud builds submit \
  --config=cloudbuild.yaml \
  --project=${PROJECT} \
  --region=${REGION} \
  --substitutions=_IMAGE_TAG=${IMAGE_TAG},_NEXT_PUBLIC_TURNSTILE_SITE_KEY=${TURNSTILE_SITE_KEY}

# Step 3: Cloud Run にデプロイ
echo ""
echo "[3/3] Cloud Run にデプロイ..."
gcloud run deploy ${SERVICE} \
  --image=${IMAGE_TAG} \
  --region=${REGION} \
  --project=${PROJECT} \
  --platform=managed \
  --port=8080 \
  --allow-unauthenticated \
  --memory=512Mi \
  --cpu=1 \
  --max-instances=1 \
  --min-instances=0 \
  --timeout=300 \
  --set-env-vars="${ENV_VARS}"

echo ""
echo "========================================"
echo "  デプロイ完了！"
echo "  上記の URL にアクセスして動作確認してください"
echo "========================================"
