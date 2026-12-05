'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { useForm } from 'react-hook-form';
import * as z from 'zod';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Loader2 } from 'lucide-react';
import type { GenerateRequest } from '@/lib/types';
import { MOVEMENT_PATTERNS } from '@/lib/constants';
import type { MovementPattern } from '@/lib/types';
import TurnstileWidget from '@/app/components/turnstile-widget';

const formSchema = z.object({
  prompt: z.string()
    .nonempty('ドット絵のモチーフは必須入力です。')
    .max(50, '50文字以内で入力してください。'),
  movement: z.string().min(1, 'アニメーションは必須入力です。'),
});

type GeneratorFormProps = {
  onGenerate: (data: GenerateRequest) => void;
  isLoading: boolean;
  onMovementChange: (pattern: MovementPattern) => void;
  /** Cloudflare Turnstile のサイトキー（未設定ならウィジェット非表示・検証なし） */
  turnstileSiteKey?: string;
  /** 生成のたびにインクリメントされるとウィジェットをリセットする */
  turnstileResetKey?: number;
};

export default function GeneratorForm({
  onGenerate,
  isLoading,
  onMovementChange,
  turnstileSiteKey,
  turnstileResetKey = 0,
}: GeneratorFormProps) {
  const form = useForm<z.infer<typeof formSchema>>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      prompt: '',
      movement: 'walking',
    },
  });

  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileError, setTurnstileError] = useState<string | null>(null);

  function onSubmit(values: z.infer<typeof formSchema>) {
    if (turnstileSiteKey && !turnstileToken) {
      setTurnstileError('ボット判定が完了していません。「成功しました」と表示されるまでお待ちください。');
      return;
    }

    setTurnstileError(null);
    // トークンは1回限り有効なため、送信時点で消費済みとして破棄する
    // （ウィジェットの再検証は turnstileResetKey 経由で親がリセットする）
    setTurnstileToken(null);
    onGenerate({ ...values, turnstileToken: turnstileToken ?? undefined });
  }

  return (
    <Form {...form}>
      <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-6 p-6 border rounded-lg shadow-sm bg-card">
        <FormField
          control={form.control}
          name="prompt"
          render={({ field }) => (
            <FormItem>
              <FormLabel>ドット絵のモチーフ</FormLabel>
              <FormControl>
                <Input placeholder="例: UFO、飛行機、車" {...field} disabled={isLoading} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name="movement"
          render={({ field }) => (
            <FormItem>
              <FormLabel>アニメーション</FormLabel>
              <Select 
                onValueChange={(value) => {
                  field.onChange(value);
                  onMovementChange(value as MovementPattern);
                }}
                defaultValue={field.value}
                disabled={isLoading}
              >
                <FormControl>
                  <SelectTrigger>
                    <SelectValue placeholder="動きを選択..." />
                  </SelectTrigger>
                </FormControl>
                <SelectContent>
                  {MOVEMENT_PATTERNS.map((pattern) => (
                    <SelectItem key={pattern.value} value={pattern.value}>
                      {pattern.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <FormMessage />
            </FormItem>
          )}
        />
        <Button type="submit" disabled={isLoading} className="w-full">
          {isLoading ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" /> 生成中...</> : 'ドット絵を生成'}
        </Button>
        {turnstileSiteKey && (
          <div className="space-y-1">
            <TurnstileWidget
              siteKey={turnstileSiteKey}
              onToken={setTurnstileToken}
              resetKey={turnstileResetKey}
              className="flex justify-center"
            />
            {turnstileError && (
              <p className="text-sm font-medium text-destructive" role="alert">{turnstileError}</p>
            )}
          </div>
        )}
      </form>
    </Form>
  );
}
