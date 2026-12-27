/** 日程详情浮在深色星空上：玻璃弹层透出深色底，正文只能用亮色系。 */
import { StyleSheet } from 'react-native';
import type { PresentationTheme } from '@shared/theme';
export const createStyles = (theme: PresentationTheme) => {
  // 玻璃弹层没有实色底，主题给浅色界面的 text.primary / secondary 在深色星空上读不出来。
  // 非玻璃主题的弹层是实色底，仍用主题文字色。
  const onDark = theme.effects.glass.enabled;
  const strong = onDark ? theme.colors.text.inverse : theme.colors.text.primary;
  const muted = onDark ? theme.colors.text.inverse : theme.colors.text.secondary;
  const faint = onDark ? theme.colors.text.inverse : theme.colors.text.tertiary;
  // 亮色下靠透明度拉层级；实色底保持主题原样。
  const fade = (value: number) => (onDark ? value : 1);
  return StyleSheet.create({
    detailScroll: { flexShrink: 1 },
    detailBody: { paddingHorizontal: theme.spacing.lg, paddingTop: theme.spacing.md, paddingBottom: theme.spacing.lg },
    upcomingHeading: { paddingHorizontal: theme.spacing.lg, fontSize: 13, color: muted, opacity: fade(0.8) },
    detailTime: { fontSize: 13, color: faint, opacity: fade(0.62) },
    detailSummary: { ...theme.typography.titleSmall, marginTop: theme.spacing.xs, color: strong },
    detailDetails: { ...theme.typography.body, color: muted, opacity: fade(0.85), lineHeight: 24 },
    detailError: { color: onDark ? '#ffadb1' : theme.colors.feedback.error, lineHeight: 20 },
    detailSections: { paddingTop: theme.spacing.xl, gap: theme.spacing.lg },
    scheduleTitle: { ...theme.typography.titleLarge, fontSize: 24, color: strong },
    plannedCard: {
      flexDirection: 'row', alignItems: 'flex-start', gap: theme.spacing.md, padding: theme.spacing.lg,
      borderRadius: theme.radius.xl, backgroundColor: onDark ? 'rgba(185, 220, 255, 0.12)' : theme.colors.surface.muted,
      borderWidth: StyleSheet.hairlineWidth, borderColor: theme.colors.border.light,
    },
    plannedIcon: {
      alignItems: 'center', justifyContent: 'center', width: 42, height: 42, borderRadius: theme.radius.lg,
      backgroundColor: onDark ? 'rgba(185, 220, 255, 0.14)' : theme.colors.surface.raised,
    },
    plannedContent: { flex: 1, gap: theme.spacing.xs },
    plannedClock: { ...theme.typography.titleLarge, color: strong, fontSize: 32, fontVariant: ['tabular-nums'] },
    records: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.light },
    recordsToggle: {
      flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', minHeight: 44, gap: theme.spacing.sm,
    },
    recordGroup: { gap: theme.spacing.sm },
    secondaryActions: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.spacing.sm },
    detailFooter: {
      paddingHorizontal: theme.spacing.lg, paddingTop: theme.spacing.md,
      borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.light,
    },
    detailLoading: { paddingVertical: theme.spacing.xl, alignItems: 'center' },
  });
};
