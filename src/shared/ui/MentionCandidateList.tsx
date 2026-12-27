import React from 'react';
import { ScrollView, StyleSheet, Text, TouchableOpacity } from 'react-native';
import { useThemedStyles, type PresentationTheme } from '@shared/theme';
import AIAvatar from './AIAvatar';

/** 调用方决定谁能被点名。列表按显示名筛选，选中时交回原对象，保留同名成员各自的身份。 */
export default function MentionCandidateList<T extends { displayName: string; avatar: string | null }>({
  candidates, query, keyExtractor, onSelect, disabled, emptyText,
}: {
  candidates: readonly T[];
  query: string;
  keyExtractor(item: T): string;
  onSelect(item: T): void;
  disabled?: boolean;
  emptyText?: string;
}) {
  const styles = useThemedStyles(createStyles);
  const keyword = query.trim().toLowerCase();
  const matches = keyword ? candidates.filter(item => item.displayName.toLowerCase().includes(keyword)) : candidates;
  if (!matches.length) return emptyText ? <Text style={styles.empty}>{emptyText}</Text> : null;

  return (
    <ScrollView style={styles.panel} contentContainerStyle={styles.content}
      nestedScrollEnabled keyboardShouldPersistTaps="handled">
      {matches.map(item => (
        <TouchableOpacity key={keyExtractor(item)} style={styles.item} activeOpacity={0.75}
          accessibilityRole="button" disabled={disabled} onPress={() => onSelect(item)}>
          <AIAvatar name={item.displayName} avatarUrl={item.avatar} size="small" />
          <Text style={styles.name} numberOfLines={1}>{item.displayName}</Text>
        </TouchableOpacity>
      ))}
    </ScrollView>
  );
}

const createStyles = (theme: PresentationTheme) => StyleSheet.create({
  panel: {
    maxHeight: 218, flexGrow: 0, backgroundColor: theme.colors.background.app,
    borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.light,
  },
  content: { paddingVertical: 6 },
  item: {
    flexDirection: 'row', alignItems: 'center', gap: theme.spacing.sm,
    minHeight: 44, paddingHorizontal: theme.spacing.md, paddingVertical: 6,
  },
  name: { flex: 1, color: theme.colors.text.primary, fontSize: 14, fontWeight: '600' },
  empty: { color: theme.colors.text.secondary, paddingVertical: theme.spacing.sm },
});
