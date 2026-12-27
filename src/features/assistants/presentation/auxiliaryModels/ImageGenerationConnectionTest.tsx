import React, { useLayoutEffect, useRef, useState } from 'react';
import { Text } from 'react-native';
import { generateImage } from '@platform/ai';
import type { ImageGenerationConnection } from '@platform/ai/ImageGenerationRequest';
import { useTheme } from '@shared/theme';
import { Button } from '@shared/ui';

export default function ImageGenerationConnectionTest({ configurationRevision, getConfiguration }: {
  configurationRevision: string;
  getConfiguration(): ImageGenerationConnection | null;
}) {
  const theme = useTheme();
  const active = useRef<AbortController | null>(null);
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<{ success: boolean; message: string } | null>(null);

  useLayoutEffect(() => {
    setTesting(false);
    setResult(null);
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [configurationRevision]);

  const test = async () => {
    if (active.current) return;
    const configuration = getConfiguration();
    if (!configuration) return;
    const controller = new AbortController();
    active.current = controller;
    setTesting(true);
    setResult(null);
    try {
      const response = await generateImage(configuration, '一只白色陶瓷杯，放在纯色背景上。', controller.signal);
      if (!controller.signal.aborted) setResult(response.success === true
        ? { success: true, message: `模型「${configuration.model}」已成功返回图片。` }
        : { success: false, message: response.error });
    } catch {
      if (!controller.signal.aborted) setResult({ success: false, message: '生图测试未能完成，请检查连接配置。' });
    } finally {
      if (active.current === controller) {
        active.current = null;
        setTesting(false);
      }
    }
  };

  return <>
    <Text style={{ color: theme.colors.text.secondary, marginBottom: theme.spacing.sm }}>
      测试会请求生成一张图片，服务商可能计费。
    </Text>
    <Button title={testing ? '生成测试图中…' : '测试生图'} variant="secondary" disabled={testing} onPress={test} />
    {result && <Text selectable accessibilityRole="alert" style={{
      color: result.success ? theme.colors.feedback.success : theme.colors.feedback.error,
      marginTop: theme.spacing.sm,
    }}>{result.message}</Text>}
  </>;
}
