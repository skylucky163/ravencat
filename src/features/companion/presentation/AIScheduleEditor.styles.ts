import { StyleSheet } from 'react-native';
import type { PresentationTheme } from '@shared/theme';

export const createEditorStyles = (theme: PresentationTheme) => {
  const onDark = theme.effects.glass.enabled;
  const text = onDark ? theme.colors.text.inverse : theme.colors.text.primary;
  return StyleSheet.create({
    section: { gap: theme.spacing.md },
    heading: { ...theme.typography.titleSmall, color: text },
    note: { ...theme.typography.bodySmall, color: onDark ? text : theme.colors.text.secondary, opacity: onDark ? 0.8 : 1 },
    field: { marginBottom: 0 },
    dateField: { flex: 3, minWidth: 135, marginBottom: 0 },
    timeField: { flex: 2, minWidth: 112, marginBottom: 0 },
    row: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.spacing.sm },
    choice: {
      minHeight: 44, minWidth: 36, alignItems: 'center', justifyContent: 'center',
      paddingHorizontal: theme.spacing.sm, paddingVertical: theme.spacing.xs,
      borderRadius: theme.radius.md, backgroundColor: onDark ? 'rgba(255, 255, 255, 0.10)' : theme.colors.surface.muted,
    },
    frequencyChoice: { flexGrow: 1 },
    selectedChoice: { backgroundColor: theme.colors.brand.primary },
    choiceText: { ...theme.typography.label, color: text },
    selectedText: { color: theme.colors.brand.onPrimary, fontWeight: '700' },
    disabled: { opacity: 0.55 },
    saveButton: { flex: 1 },
  });
};
