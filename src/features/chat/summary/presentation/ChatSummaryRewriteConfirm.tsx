/** 旧版自动摘要缺少通话来源时先确认；偏好只在勾选并确认重写后保存。 */
import React, { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Check, Square } from 'lucide-react-native';
import { Button, ModalSheet } from '@shared/ui';
import { useTheme } from '@shared/theme';

const SKIP_LEGACY_CONFIRM_KEY = 'chat.summary.rewrite.skip-legacy-call-warning';
export const shouldConfirmLegacyChatSummaryRewrite = async () =>
  await AsyncStorage.getItem(SKIP_LEGACY_CONFIRM_KEY) !== 'true';

export default function ChatSummaryRewriteConfirm({ visible, onCancel, onConfirm }: {
  visible: boolean; onCancel(): void; onConfirm(): void;
}) {
  const theme = useTheme();
  const [skip, setSkip] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const busy = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const confirm = async () => {
    if (busy.current) return;
    busy.current = true;
    setSaving(true);
    try {
      if (skip) await AsyncStorage.setItem(SKIP_LEGACY_CONFIRM_KEY, 'true');
      if (mounted.current) onConfirm();
    } catch (cause) {
      if (mounted.current) {
        setError(cause instanceof Error ? cause.message : '无法保存提示偏好');
        setSaving(false);
      }
      busy.current = false;
    }
  };
  return <ModalSheet visible={visible} title="重新总结" onClose={() => { if (!saving) onCancel(); }}>
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={[styles.text, { color: theme.colors.text.primary }]}>
        AI 将根据这段摘要对应的最新聊天记录重新生成摘要。已删除的消息不会参与总结，已修改的消息以当前内容为准。{'\n\n'}
        此摘要由旧版本生成，未记录对应的通话来源。如果原摘要包含通话内容，重新总结后可能丢失这些信息。
      </Text>
      <Pressable accessibilityRole="checkbox" accessibilityLabel="不再提示" accessibilityState={{ checked: skip, disabled: saving }} disabled={saving} onPress={() => setSkip(!skip)} style={styles.checkbox}>
        {skip ? <Check size={22} color={theme.colors.brand.primary} /> : <Square size={22} color={theme.colors.text.secondary} />}
        <Text style={{ color: theme.colors.text.primary }}>不再提示</Text>
      </Pressable>
      {error ? <Text accessibilityRole="alert" style={{ color: theme.colors.feedback.error }}>{error}</Text> : null}
      <View style={styles.buttons}>
        <Button title="取消" variant="secondary" disabled={saving} onPress={onCancel} />
        <Button title="确认重写" disabled={saving} onPress={() => { void confirm(); }} />
      </View>
    </ScrollView>
  </ModalSheet>;
}

const styles = StyleSheet.create({
  content: { padding: 20, gap: 18 }, text: { fontSize: 14, lineHeight: 23 },
  checkbox: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44 },
  buttons: { flexDirection: 'row', justifyContent: 'flex-end', gap: 12 },
});
