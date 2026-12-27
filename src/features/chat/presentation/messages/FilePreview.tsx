// 文件预览页面 - 分块虚拟列表展示文件内容，避免超大 TXT 单 TextView 排版卡死
import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { FlashList } from '@shopify/flash-list';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';

import { readPersistentMediaAsText } from '@platform/device/DeviceMediaService';
import { isChatAttachmentFilePreviewable } from '../../messages/application/AttachmentParser';
import { useThemedStyles } from '@shared/theme';
import type { PresentationTheme } from '@shared/theme';
import NavigationHeader from '@shared/ui/NavigationHeader';

interface FilePreviewProps {
  fileUri?: string | null;
  fileName?: string | null;
  mimeType?: string | null;
  onBack?: () => void;
}

const PREVIEW_CHUNK_CHARACTERS = 3_000;

/** 优先在换行边界切分，并避免把 emoji 代理对拆到两个块。 */
export function splitFilePreviewChunks(text: string, maxCharacters = PREVIEW_CHUNK_CHARACTERS): string[] {
  const chunks: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + maxCharacters, text.length);
    if (end < text.length) {
      const newline = text.lastIndexOf('\n', end);
      if (newline > start) end = newline + 1;
      if (end > start + 1 && text.charCodeAt(end - 1) >= 0xd800 && text.charCodeAt(end - 1) <= 0xdbff) end -= 1;
    }
    chunks.push(text.slice(start, end));
    start = end;
  }
  return chunks;
}

const createStyles = (theme: PresentationTheme) =>
  StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: theme.colors.background.app,
    },
    content: {
      flex: 1,
    },
    centerContent: {
      flex: 1,
      justifyContent: 'center',
      alignItems: 'center',
      padding: 24,
    },
    loadingText: {
      marginTop: 12,
      fontSize: 14,
      color: theme.colors.text.secondary,
    },
    scrollView: {
      flex: 1,
    },
    scrollContent: {
      padding: 16,
    },
    fileContent: {
      fontSize: 14,
      lineHeight: 22,
      color: theme.colors.text.primary,
      fontFamily: 'monospace',
    },
    unsupportedTitle: {
      marginTop: 16,
      fontSize: 16,
      fontWeight: '500',
      color: theme.colors.text.secondary,
    },
    fileNameText: {
      marginTop: 8,
      fontSize: 14,
      color: theme.colors.text.tertiary,
    },
  });

export default function FilePreview({
  fileUri,
  fileName,
  onBack,
}: FilePreviewProps) {
  const [content, setContent] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const styles = useThemedStyles(createStyles);

  const isTextFile = isChatAttachmentFilePreviewable({
    fileName: fileName || '',
  });
  const chunks = useMemo(() => (content ? splitFilePreviewChunks(content) : []), [content]);

  useEffect(() => {
    if (!fileUri) {
      setContent(null);
      setError(null);
      return;
    }

    async function loadContent() {
      if (!isTextFile) {
        return;
      }

      setLoading(true);
      setError(null);

      try {
        const text = await readPersistentMediaAsText(fileUri);
        setContent(text);
      } catch (err) {
        setError(err instanceof Error ? err.message : '无法读取文件内容');
      } finally {
        setLoading(false);
      }
    }

    void loadContent();
  }, [fileUri, isTextFile]);

  const renderContent = () => {
    if (!fileUri) {
      return (
        <View style={styles.centerContent}>
          <Ionicons name="document-outline" size={64} color={styles.fileNameText.color} />
          <Text style={styles.unsupportedTitle}>文件地址无效</Text>
          <Text style={styles.fileNameText}>无法找到该文件的位置信息</Text>
        </View>
      );
    }

    if (loading) {
      return (
        <View style={styles.centerContent}>
          <ActivityIndicator size="large" color={styles.loadingText.color} />
          <Text style={styles.loadingText}>加载中...</Text>
        </View>
      );
    }

    if (error) {
      return (
        <View style={styles.centerContent}>
          <Ionicons name="alert-circle-outline" size={64} color={styles.fileNameText.color} />
          <Text style={styles.unsupportedTitle}>无法读取文件</Text>
          <Text style={styles.fileNameText}>{error}</Text>
        </View>
      );
    }

    if (!isTextFile) {
      return (
        <View style={styles.centerContent}>
          <Ionicons name="document-outline" size={64} color={styles.fileNameText.color} />
          <Text style={styles.unsupportedTitle}>此文件类型暂不支持预览</Text>
          {fileName ? <Text style={styles.fileNameText}>{fileName}</Text> : null}
        </View>
      );
    }

    return (
      <FlashList
        style={styles.scrollView}
        contentContainerStyle={styles.scrollContent}
        data={chunks}
        keyExtractor={(_, index) => String(index)}
        renderItem={({ item }) => <Text selectable style={styles.fileContent}>{item}</Text>}
      />
    );
  };

  return (
    <SafeAreaView style={styles.container} edges={['top', 'left', 'right', 'bottom']}>
      <NavigationHeader
        title={fileName || '文件预览'}
        onGoBack={onBack}
      />
      <View style={styles.content}>
        {renderContent()}
      </View>
    </SafeAreaView>
  );
}
