/** 思念引擎全局设置、AI 列表与个人详情页样式。 */

import { StyleSheet } from 'react-native';
import type { PresentationTheme } from '@shared/theme';

function withHexAlpha(color: string, alphaHex: string, fallback: string): string {
  return /^#[0-9a-fA-F]{6}$/.test(color) ? `${color}${alphaHex}` : fallback;
}

const AVATAR_SIZE = 36;
const ITEM_ICON_SIZE = 32;

export const createLongingStyles = (theme: PresentationTheme) => {
  const flatBorder = !theme.effects.glass.enabled
    && theme.colors.background.screen === theme.colors.surface.default;
  const brandSoft = withHexAlpha(theme.colors.brand.primary, '16', theme.colors.surface.muted);
  const errorSoft = withHexAlpha(theme.colors.feedback.error, '16', theme.colors.surface.muted);

  return StyleSheet.create({
    screenContainer: { flex: 1, backgroundColor: theme.colors.background.app },
    keyboardContainer: { flex: 1 },
    scrollView: { flex: 1, backgroundColor: theme.colors.background.screen },
    scrollContent: { paddingBottom: theme.spacing.xxl },
    loadingBox: { paddingVertical: theme.spacing.xxl, alignItems: 'center' },
    errorCard: {
      marginHorizontal: theme.spacing.lg,
      marginTop: theme.spacing.md,
      padding: theme.spacing.md,
      borderRadius: theme.radius.md,
      backgroundColor: theme.colors.surface.default,
    },
    errorText: { color: theme.colors.feedback.error, fontSize: 13, lineHeight: 19 },
    sectionHeaderRow: {
      marginHorizontal: theme.spacing.lg,
      marginTop: theme.spacing.lg,
      marginBottom: theme.spacing.xs,
      minHeight: 22,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: theme.spacing.sm,
    },
    sectionTitle: { fontSize: 13, fontWeight: '500', color: theme.colors.text.secondary },
    sectionMeta: { fontSize: 12, color: theme.colors.text.tertiary },
    resetButton: { paddingVertical: 2, paddingHorizontal: 4 },
    resetButtonText: { fontSize: 13, fontWeight: '600', color: theme.colors.brand.primary },
    card: {
      marginHorizontal: theme.spacing.lg,
      borderRadius: theme.radius.lg,
      overflow: 'hidden',
      backgroundColor: theme.colors.surface.default,
      ...(flatBorder ? {
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: theme.colors.border.default,
      } : {}),
    },
    firstCard: { marginTop: theme.spacing.md },
    fieldCardContent: {
      paddingHorizontal: theme.spacing.lg,
      paddingVertical: theme.spacing.md,
    },
    identitySwitchRow: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: theme.spacing.lg,
      paddingVertical: 14,
    },
    identityAvatar: { marginRight: theme.spacing.md },
    identityCopy: { flex: 1, minWidth: 0, marginRight: theme.spacing.md },
    identityNameRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    identityName: {
      flexShrink: 1,
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.text.primary,
    },
    identitySubtitle: {
      marginTop: 3,
      fontSize: 12,
      lineHeight: 17,
      color: theme.colors.text.secondary,
    },
    meterSection: {
      paddingHorizontal: theme.spacing.lg,
      paddingTop: theme.spacing.md,
      paddingBottom: theme.spacing.lg,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.colors.border.light,
    },
    meterHeaderRow: {
      flexDirection: 'row',
      alignItems: 'baseline',
      justifyContent: 'space-between',
    },
    meterTitle: { fontSize: 14, fontWeight: '500', color: theme.colors.text.secondary },
    meterPercent: {
      fontSize: 22,
      fontWeight: '700',
      color: theme.colors.brand.primary,
      fontVariant: ['tabular-nums'],
    },
    meterTrack: {
      marginTop: theme.spacing.sm,
      height: 8,
      borderRadius: theme.radius.round,
      backgroundColor: theme.colors.surface.muted,
      overflow: 'hidden',
    },
    meterFill: {
      height: '100%',
      borderRadius: theme.radius.round,
      backgroundColor: theme.colors.brand.primary,
    },
    meterBreakdownRow: {
      marginTop: theme.spacing.sm,
      flexDirection: 'row',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: theme.spacing.lg,
    },
    meterBreakdownItem: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    meterDotBrand: {
      width: 6,
      height: 6,
      borderRadius: 3,
      backgroundColor: theme.colors.brand.primary,
    },
    meterDotSecondary: {
      width: 6,
      height: 6,
      borderRadius: 3,
      backgroundColor: theme.colors.text.tertiary,
    },
    meterBreakdownText: {
      fontSize: 12,
      color: theme.colors.text.secondary,
      fontVariant: ['tabular-nums'],
    },
    statusCallout: {
      marginTop: theme.spacing.md,
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.sm,
      borderRadius: theme.radius.md,
      backgroundColor: theme.colors.surface.muted,
    },
    statusCalloutText: {
      fontSize: 13,
      lineHeight: 19,
      color: theme.colors.text.secondary,
    },
    itemRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      paddingHorizontal: theme.spacing.lg,
      paddingVertical: 13,
      gap: theme.spacing.md,
    },
    itemDivider: {
      height: StyleSheet.hairlineWidth,
      marginLeft: theme.spacing.lg + ITEM_ICON_SIZE + theme.spacing.md,
      backgroundColor: theme.colors.border.light,
    },
    itemIconBox: {
      width: ITEM_ICON_SIZE,
      height: ITEM_ICON_SIZE,
      marginTop: 1,
      borderRadius: theme.radius.md,
      alignItems: 'center',
      justifyContent: 'center',
    },
    itemIconBoxActive: { backgroundColor: brandSoft },
    itemIconBoxMuted: { backgroundColor: theme.colors.surface.muted },
    itemCopy: { flex: 1, minWidth: 0 },
    itemTitle: {
      fontSize: 15,
      lineHeight: 21,
      fontWeight: '500',
      color: theme.colors.text.primary,
    },
    itemTitleMuted: { color: theme.colors.text.secondary },
    itemMeta: {
      marginTop: 3,
      fontSize: 12,
      lineHeight: 17,
      color: theme.colors.text.secondary,
    },
    itemBadge: {
      marginTop: 2,
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: theme.radius.round,
    },
    itemBadgeActive: { backgroundColor: brandSoft },
    itemBadgeMuted: { backgroundColor: theme.colors.surface.muted },
    itemBadgeTextActive: { fontSize: 11, fontWeight: '600', color: theme.colors.brand.primary },
    itemBadgeTextMuted: { fontSize: 11, fontWeight: '500', color: theme.colors.text.tertiary },
    emptyBox: { paddingVertical: theme.spacing.xl, paddingHorizontal: theme.spacing.lg, alignItems: 'center' },
    emptyText: { fontSize: 14, lineHeight: 20, color: theme.colors.text.secondary, textAlign: 'center' },
    assistantRow: {
      minHeight: 58,
      paddingHorizontal: theme.spacing.lg,
      paddingVertical: 11,
      flexDirection: 'row',
      alignItems: 'center',
    },
    assistantDivider: {
      height: StyleSheet.hairlineWidth,
      marginLeft: theme.spacing.lg + AVATAR_SIZE + theme.spacing.md,
      backgroundColor: theme.colors.border.light,
    },
    assistantMeta: {
      flex: 1,
      minWidth: 0,
      marginLeft: theme.spacing.md,
      marginRight: theme.spacing.sm,
    },
    assistantTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    assistantName: {
      flexShrink: 1,
      fontSize: 15,
      fontWeight: '500',
      color: theme.colors.text.primary,
    },
    assistantNameMuted: { color: theme.colors.text.secondary },
    assistantSubtitle: {
      marginTop: 2,
      fontSize: 12,
      lineHeight: 16,
      color: theme.colors.text.secondary,
    },
    hostTag: {
      paddingHorizontal: 6,
      paddingVertical: 1,
      borderRadius: theme.radius.sm,
      backgroundColor: brandSoft,
    },
    hostTagText: { fontSize: 10, fontWeight: '600', color: theme.colors.brand.primary },
    blockedTag: {
      paddingHorizontal: 6,
      paddingVertical: 1,
      borderRadius: theme.radius.sm,
      backgroundColor: errorSoft,
    },
    blockedTagText: { fontSize: 10, fontWeight: '600', color: theme.colors.feedback.error },
    assistantRight: { flexDirection: 'row', alignItems: 'center', gap: 4, flexShrink: 0 },
    assistantStatus: { fontSize: 13, color: theme.colors.text.secondary },
    assistantStatusCustom: {
      fontSize: 13,
      fontWeight: '600',
      color: theme.colors.brand.primary,
      fontVariant: ['tabular-nums'],
    },
    assistantStatusMuted: { fontSize: 13, color: theme.colors.text.tertiary },
  });
};
