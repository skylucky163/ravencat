/** 用户与 AI 个人资料列表及单字段编辑页共用的纯展示外壳。 */
import React, { type ReactNode } from 'react';
import { ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { ThemedSurface, useThemedStyles, type PresentationTheme } from '@shared/theme';
import { AutoSaveErrors } from './AutoSaveErrors';
import InputField, { type InputFieldProps } from './InputField';
import KeyboardAvoidingContainer from './KeyboardAvoidingContainer';
import NavigationHeader from './NavigationHeader';

export interface ProfileDetailsRow {
  key: string;
  label: string;
  value: string;
  onPress(): void;
}

export interface ProfileDetailsListProps {
  title: string;
  onBack(): void;
  avatar: ReactNode;
  avatarBusy?: boolean;
  onAvatarPress(): void;
  rows: readonly ProfileDetailsRow[];
  error: string | null;
  onRetry(): void;
  onRestore(): void;
  note: string;
}

export interface ProfileFieldEditorProps {
  title: string;
  onBack(): void;
  value: string;
  onChangeText(value: string): void;
  onBlur(): void;
  error?: string;
  placeholder: string;
  maxLength?: number;
  keyboardType?: InputFieldProps['keyboardType'];
  autoGrow?: boolean;
  hint?: string;
  saveError: string | null;
  blocked: boolean;
  onRetry(): void;
  onRestore(): void;
}

const createStyles = (theme: PresentationTheme) => StyleSheet.create({
  screen: { flex: 1, backgroundColor: theme.colors.background.screen },
  content: { paddingTop: theme.spacing.md, paddingBottom: theme.spacing.xl },
  section: {
    backgroundColor: theme.colors.surface.default,
    ...(theme.effects.glass.enabled ? { marginHorizontal: theme.spacing.lg, borderRadius: theme.radius.lg, overflow: 'hidden' as const } : {}),
  },
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 62, paddingVertical: 16, paddingHorizontal: theme.spacing.lg },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: theme.colors.border.light, marginLeft: theme.spacing.lg },
  label: { color: theme.colors.text.primary, fontSize: 16, minWidth: 76 },
  value: { flex: 1, color: theme.colors.text.secondary, fontSize: 16, textAlign: 'right', marginLeft: theme.spacing.md, marginRight: theme.spacing.sm },
  emptyValue: { color: theme.colors.text.tertiary },
  avatar: { flex: 1, alignItems: 'flex-end', marginRight: theme.spacing.sm },
  note: { color: theme.colors.text.tertiary, fontSize: 12, lineHeight: 19, paddingHorizontal: theme.spacing.lg, marginTop: theme.spacing.md },
  editor: { padding: theme.spacing.lg },
});

export function ProfileDetailsList({
  title,
  onBack,
  avatar,
  avatarBusy = false,
  onAvatarPress,
  rows,
  error,
  onRetry,
  onRestore,
  note,
}: ProfileDetailsListProps) {
  const styles = useThemedStyles(createStyles);
  return <>
    <NavigationHeader title={title} onGoBack={onBack} />
    <ScrollView contentContainerStyle={styles.content}>
      <ThemedSurface nativeGlass variant="card" style={styles.section}>
        <TouchableOpacity style={styles.row} accessibilityRole="button" accessibilityLabel="修改头像"
          onPress={onAvatarPress} disabled={avatarBusy} activeOpacity={0.7}>
          <Text style={styles.label}>头像</Text>
          <View style={styles.avatar}>{avatar}</View>
        </TouchableOpacity>
        {rows.map((row) => (
          <React.Fragment key={row.key}>
            <View style={styles.divider} />
            <TouchableOpacity style={styles.row} onPress={row.onPress} disabled={avatarBusy}
              accessibilityRole="button" accessibilityLabel={`修改${row.label}`} activeOpacity={0.7}>
              <Text style={styles.label}>{row.label}</Text>
              <Text numberOfLines={1} style={[styles.value, !row.value && styles.emptyValue]}>
                {row.value || '未填写'}
              </Text>
            </TouchableOpacity>
          </React.Fragment>
        ))}
      </ThemedSurface>
      <AutoSaveErrors error={error} blocked={false} retry={onRetry} restore={onRestore} />
      <Text style={styles.note}>{note}</Text>
    </ScrollView>
  </>;
}

export function ProfileFieldEditor({
  title,
  onBack,
  value,
  onChangeText,
  onBlur,
  error,
  placeholder,
  maxLength,
  keyboardType = 'default',
  autoGrow = false,
  hint = '离开输入框时自动保存，返回时会完成保存。',
  saveError,
  blocked,
  onRetry,
  onRestore,
}: ProfileFieldEditorProps) {
  const styles = useThemedStyles(createStyles);
  return <KeyboardAvoidingContainer style={styles.screen}>
    <NavigationHeader title={title} onGoBack={onBack} />
    <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={styles.editor}>
      <InputField
        value={value}
        onChangeText={onChangeText}
        onBlur={onBlur}
        error={error}
        placeholder={placeholder}
        maxLength={maxLength}
        keyboardType={keyboardType}
        autoGrow={autoGrow}
        hint={hint}
      />
      <AutoSaveErrors error={saveError} blocked={blocked} retry={onRetry} restore={onRestore} />
    </ScrollView>
  </KeyboardAvoidingContainer>;
}
