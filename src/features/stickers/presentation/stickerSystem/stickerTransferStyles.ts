/** 导入导出页共享样式；与表情包系统首页样式分开，避免单文件超长。 */

import { StyleSheet } from 'react-native';
import { useTheme } from '@shared/theme';
import type { PresentationTheme } from '@shared/theme';

export const createStickerTransferStyles = (theme: PresentationTheme) =>
  StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: theme.colors.background.screen,
    },
    scrollContent: {
      paddingHorizontal: theme.spacing.lg,
      paddingBottom: theme.spacing.xl,
    },
    sectionTitle: {
      fontSize: 12,
      color: theme.colors.text.secondary,
      marginTop: theme.spacing.lg,
      marginBottom: theme.spacing.xs,
    },
    card: {
      backgroundColor: theme.colors.surface.default,
      borderRadius: theme.radius.lg,
      overflow: 'hidden',
    },
    hint: {
      fontSize: 12,
      color: theme.colors.text.tertiary,
      lineHeight: 18,
      marginTop: theme.spacing.xs,
    },
    helpText: {
      fontSize: 12,
      color: theme.colors.text.secondary,
      lineHeight: 18,
      padding: theme.spacing.md,
    },
    chipRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: theme.spacing.sm,
      marginTop: theme.spacing.xs,
    },
    sourceButton: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.sm,
      flexGrow: 1,
      flexBasis: '46%',
      minHeight: 52,
      paddingHorizontal: theme.spacing.md,
      borderRadius: theme.radius.md,
      borderWidth: 1,
      borderColor: theme.colors.border.light,
      backgroundColor: theme.colors.surface.default,
    },
    sourceLabel: { fontSize: 14, color: theme.colors.text.primary, flexShrink: 1 },
    sourceCard: { marginTop: theme.spacing.lg, padding: theme.spacing.md },
    sourceDescription: { fontSize: 14, lineHeight: 22, color: theme.colors.text.secondary },
    processingHint: { marginTop: theme.spacing.xs, marginHorizontal: theme.spacing.md, marginBottom: theme.spacing.sm },
    chip: {
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: 999,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.colors.border.light,
      backgroundColor: theme.colors.surface.default,
    },
    chipActive: {
      borderColor: theme.colors.brand.primary,
      backgroundColor: theme.colors.brand.primary + '14',
    },
    chipText: {
      fontSize: 13,
      color: theme.colors.text.secondary,
    },
    chipTextActive: {
      color: theme.colors.brand.primary,
      fontWeight: '600',
    },
    actionRow: {
      flexDirection: 'row',
      gap: theme.spacing.sm,
      marginTop: theme.spacing.md,
    },
    actionButton: {
      flex: 1,
      borderRadius: theme.radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.colors.border.light,
      alignItems: 'center',
      paddingVertical: 10,
      backgroundColor: theme.colors.surface.default,
    },
    actionButtonPrimary: {
      backgroundColor: theme.colors.brand.primary,
      borderColor: theme.colors.brand.primary,
    },
    actionButtonDisabled: {
      opacity: 0.4,
    },
    actionButtonText: {
      fontSize: 13,
      color: theme.colors.text.primary,
    },
    actionButtonTextPrimary: {
      color: theme.colors.text.inverse,
      fontWeight: '600',
    },
    previewRow: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingVertical: 8,
      paddingHorizontal: theme.spacing.md,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.colors.border.light,
    },
    previewInfo: { flex: 1 },
    previewLabel: {
      fontSize: 13,
      color: theme.colors.text.primary,
    },
    previewMeta: {
      fontSize: 12,
      color: theme.colors.text.tertiary,
      marginLeft: theme.spacing.sm,
    },
    thumbnail: {
      width: 40,
      height: 40,
      borderRadius: theme.radius.sm,
      backgroundColor: theme.colors.surface.muted,
      marginRight: theme.spacing.sm,
    },
    stateText: {
      fontSize: 13,
      color: theme.colors.text.secondary,
      paddingVertical: theme.spacing.md,
      textAlign: 'center',
    },
    errorText: {
      fontSize: 12,
      color: theme.colors.feedback.error,
      lineHeight: 18,
      marginTop: theme.spacing.xs,
    },
    resultLine: {
      fontSize: 13,
      color: theme.colors.text.secondary,
      paddingHorizontal: theme.spacing.md,
      paddingTop: 4,
    },
    failureLine: {
      fontSize: 13,
      lineHeight: 20,
      color: theme.colors.feedback.error,
      paddingHorizontal: theme.spacing.md,
      paddingTop: 2,
    },
    groupItem: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingVertical: 12,
      paddingHorizontal: theme.spacing.lg,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.colors.border.light,
    },
    groupItemActive: {
      backgroundColor: theme.colors.brand.primary + '14',
    },
    groupItemText: {
      fontSize: 15,
      color: theme.colors.text.primary,
    },
    sheetScroll: {
      flexShrink: 1,
    },
  });

export type StickerTransferStyles = ReturnType<typeof createStickerTransferStyles>;

export function useStickerTransferStyles(): StickerTransferStyles {
  const theme = useTheme();
  return createStickerTransferStyles(theme);
}
