'use server';

import { generateJsonObject } from '@/ai/generate-json';
import { ModerationBlockedError, screenInput } from '@/lib/moderation';
import {
  PixelArtInputSchema,
  PixelArtDataSchema,
  type PixelArtInput,
  type PixelArtData,
} from '@/lib/types';

/**
 * @fileoverview テキスト生成 AI（既定は Qwen Cloud の qwen4-35b-a3b）で
 * ユーザー指示に基づくドット絵データ（ピクセルマップ、パレット、SVG）を生成します。
 *
 * 使用するプロバイダは `AI_PROVIDER`（qwen | gemini）で切り替わります。
 * 詳細は `src/ai/generate-json.ts` と `docs/qwen.md` を参照。
 */

/** 生成するドット絵の一辺（16x16 固定。`src/lib/code-templates.ts` の描画もこの値）。 */
const GRID_SIZE = 16;

/** 出力の構造。標準 JSON Schema で定義し、各プロバイダの形式へ変換して渡す。 */
const PIXEL_ART_JSON_SCHEMA = {
  type: 'object',
  properties: {
    pixelMap: {
      type: 'array',
      items: { type: 'array', items: { type: 'integer' } },
      description: 'ドット絵のピクセル配置を表す16x16の2次元配列。0は透明ピクセル。',
    },
    palette: {
      type: 'array',
      items: { type: 'string' },
      description: '使用する色の配列（HEX形式）。例: ["transparent", "#000000"]',
    },
    description: {
      type: 'string',
      description: 'AIが生成したドット絵の創造的な短い説明。',
    },
    svgString: {
      type: 'string',
      description: 'プレビュー表示用のSVGイメージ文字列。<svg>...</svg>の形式。',
    },
  },
  required: ['pixelMap', 'palette', 'description', 'svgString'],
};

/**
 * スキーマでは表現できない制約（次元・パレット番号の範囲・SVG の形式）を検証する。
 * Qwen は JSON Schema を強制しないため、ここで弾いてリトライさせる。
 * 返り値はモデルへ返す修正指示（英語の方が安定するため英語）。
 */
function findPixelArtIssues(data: PixelArtData): string[] {
  const issues: string[] = [];

  if (data.pixelMap.length !== GRID_SIZE) {
    issues.push(`pixelMap must have exactly ${GRID_SIZE} rows, but has ${data.pixelMap.length}.`);
  }
  data.pixelMap.forEach((row, y) => {
    if (row.length !== GRID_SIZE) {
      issues.push(`pixelMap[${y}] must have exactly ${GRID_SIZE} cells, but has ${row.length}.`);
    }
  });

  if (data.palette.length < 2) {
    issues.push('palette must contain "transparent" at index 0 and at least one HEX color.');
  } else if (data.palette[0] !== 'transparent') {
    issues.push('palette[0] must be the string "transparent".');
  }
  data.palette.forEach((color, index) => {
    if (index === 0) return;
    if (!/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(color)) {
      issues.push(`palette[${index}] must be a HEX color such as "#FF0000", but is "${color}".`);
    }
  });

  const maxIndex = data.pixelMap.reduce(
    (max, row) => row.reduce((rowMax, value) => (value > rowMax ? value : rowMax), max),
    -1
  );
  if (maxIndex >= data.palette.length) {
    issues.push(
      `pixelMap contains index ${maxIndex}, but palette has only ${data.palette.length} entries.`
    );
  }

  if (!data.svgString.trim().startsWith('<svg')) {
    issues.push('svgString must start with "<svg" (no markdown code fences, no extra text).');
  }

  if (!data.description.trim()) {
    issues.push('description must not be empty.');
  }

  return issues;
}

function buildPrompt(prompt: string, movement: string, correction?: string): string {
  const base = `ユーザーの指示に基づいて、16x16のドット絵を生成してください。

### ユーザーの指示:
- ドット絵のモチーフ: ${prompt}
- 動き: ${movement}

### 出力要件:
1.  **pixelMap**: 16x16の2次元配列で、各セルには対応するpaletteのインデックスが入ります。**必ず16行・各行16要素**にしてください。透明な部分は0にしてください。
2.  **palette**: 色の配列です。0番目の色は常に透明を意味する 'transparent' にしてください。実際の色の指定は1番目から始めてください。HEX形式（例: #FF0000）で色を指定してください。
3.  **description**: 生成したドット絵の短い説明（日本語で100文字以内）。
4.  **svgString**: 上記のpixelMapとpaletteを基に、プレビュー用のSVG文字列を生成してください。SVGの各ピクセルは10x10の<rect>要素で表現してください。SVGのルート要素は <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 160" style="image-rendering: pixelated;"> のようになっている必要があります。

### 例:
もしpixelMapの(0,0)が1で、paletteの1が#FF0000なら、SVGには<rect x="0" y="0" width="10" height="10" fill="#FF0000" />が含まれます。pixelMapの値が0のセルに対応する<rect>は含めないでください。

### 出力形式:
次の4つのキーだけを持つ JSON オブジェクトを出力してください。前後に説明文やコードフェンス（\`\`\`）を付けないでください。
{"pixelMap": number[16][16], "palette": string[], "description": string, "svgString": string}`;

  if (!correction) {
    return base;
  }

  return `${base}

### 前回の出力に問題がありました。次の点を必ず修正して、もう一度 JSON 全体を出力してください:
${correction}`;
}

/** 1回分の生成・パース・検証。失敗時は修正指示を返し、呼び出し側がリトライする。 */
async function attemptGeneration(
  prompt: string,
  movement: string,
  correction?: string
): Promise<{ data?: PixelArtData; issues: string[] }> {
  const { text } = await generateJsonObject({
    prompt: buildPrompt(prompt, movement, correction),
    schemaName: 'pixel_art',
    jsonSchema: PIXEL_ART_JSON_SCHEMA,
  });

  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { issues: ['The response was not valid JSON. Output only the JSON object.'] };
  }

  const parsed = PixelArtDataSchema.safeParse(json);
  if (!parsed.success) {
    const issues = parsed.error.issues.map(
      (issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`
    );
    return { issues };
  }

  const issues = findPixelArtIssues(parsed.data);
  return issues.length === 0 ? { data: parsed.data, issues } : { issues };
}

/** 生成の最大試行回数。1回目が失敗したときだけ、問題点を伝えて再生成する。 */
const MAX_ATTEMPTS = 2;

export async function generatePixelArtData(input: PixelArtInput): Promise<PixelArtData> {
  const parsedInput = PixelArtInputSchema.safeParse(input);
  if (!parsedInput.success) {
    const error = new Error('Invalid input');
    (error as Error & { details: unknown }).details = parsedInput.error.flatten();
    throw error;
  }

  // 生成前の入力モデレーション（jev）。危険項目の確率が閾値以上なら理由を返して中断する。
  const moderation = await screenInput({
    prompt: parsedInput.data.prompt,
    movement: parsedInput.data.movement,
  });
  if (moderation.action === 'block') {
    throw new ModerationBlockedError(moderation);
  }

  let issues: string[] = [];
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const result = await attemptGeneration(
      parsedInput.data.prompt,
      parsedInput.data.movement,
      issues.length > 0 ? issues.map((issue) => `- ${issue}`).join('\n') : undefined
    );

    if (result.data) {
      return result.data;
    }

    issues = result.issues;
    console.warn(`[generate] attempt ${attempt}/${MAX_ATTEMPTS} rejected:`, issues.join(' / '));
  }

  const error = new Error('Schema validation failed');
  (error as Error & { details: unknown }).details = { issues };
  throw error;
}
