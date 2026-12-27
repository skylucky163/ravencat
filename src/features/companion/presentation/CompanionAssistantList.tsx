import React from 'react';
import { Text, TouchableOpacity, View } from 'react-native';
import { ChevronRight } from 'lucide-react-native';
import { getAssistantDisplayName, type AIAssistantSummary } from '@features/assistants';
import { useTheme, useThemedStyles } from '@shared/theme';
import { AIAvatar } from '@shared/ui';
import { formatNaturalDuration, type LongingProfileSummary } from '../domain/Longing';
import { createLongingStyles } from './LongingScreen.styles';

function describeAssistantStatus(
  ai: AIAssistantSummary,
  profile: LongingProfileSummary | undefined,
): { label: string; tone: 'default' | 'custom' | 'muted' } {
  if (profile?.disabled) return { label: '已暂停', tone: 'muted' };
  if (ai.isBlocked) return { label: '暂停行动', tone: 'muted' };
  if (!ai.model) return { label: '未配置模型', tone: 'muted' };
  if (profile?.naturalMinutes != null) {
    return { label: formatNaturalDuration(profile.naturalMinutes), tone: 'custom' };
  }
  return { label: '跟随默认', tone: 'default' };
}

export default function CompanionAssistantList({ assistants, profiles, onChoose }: {
  assistants: AIAssistantSummary[];
  profiles?: ReadonlyMap<string, LongingProfileSummary>;
  onChoose(id: string): void;
}) {
  const theme = useTheme();
  const styles = useThemedStyles(createLongingStyles);
  if (!assistants.length) {
    return (
      <View style={styles.emptyBox}>
        <Text style={styles.emptyText}>还没有 AI</Text>
      </View>
    );
  }
  return (
    <>
      {assistants.map((ai, index) => {
        const name = getAssistantDisplayName(ai);
        const profile = profiles?.get(ai.id);
        const status = describeAssistantStatus(ai, profile);
        const muted = Boolean(profile?.disabled || ai.isBlocked || !ai.model);
        const subtitleParts = [
          profile?.running ? '正在行动' : null,
          profile && profile.activeItemCount > 0 ? `${profile.activeItemCount} 项牵挂` : null,
        ].filter(Boolean);
        return (
          <React.Fragment key={ai.id}>
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel={name}
              activeOpacity={0.7}
              style={styles.assistantRow}
              onPress={() => onChoose(ai.id)}
            >
              <AIAvatar name={name} avatarUrl={ai.avatar} size="small" shape="rounded" />
              <View style={styles.assistantMeta}>
                <View style={styles.assistantTitleRow}>
                  <Text style={[styles.assistantName, muted && styles.assistantNameMuted]} numberOfLines={1}>
                    {name}
                  </Text>
                  {ai.isHostAI ? (
                    <View style={styles.hostTag}>
                      <Text style={styles.hostTagText}>主理</Text>
                    </View>
                  ) : null}
                  {ai.isBlocked ? (
                    <View style={styles.blockedTag}>
                      <Text style={styles.blockedTagText}>已拉黑</Text>
                    </View>
                  ) : null}
                </View>
                {subtitleParts.length > 0 ? (
                  <Text style={styles.assistantSubtitle} numberOfLines={1}>
                    {subtitleParts.join(' · ')}
                  </Text>
                ) : null}
              </View>
              <View style={styles.assistantRight}>
                <Text
                  style={
                    status.tone === 'custom'
                      ? styles.assistantStatusCustom
                      : status.tone === 'muted'
                        ? styles.assistantStatusMuted
                        : styles.assistantStatus
                  }
                >
                  {status.label}
                </Text>
                <ChevronRight size={16} color={theme.colors.text.tertiary} />
              </View>
            </TouchableOpacity>
            {index < assistants.length - 1 ? <View style={styles.assistantDivider} /> : null}
          </React.Fragment>
        );
      })}
    </>
  );
}
