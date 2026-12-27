import React from 'react';
import { Pressable, Text } from 'react-native';
import { ThemedSurface, useThemedStyles } from '@shared/theme';
import { createAssistantProfileEntriesStyles } from './AssistantProfileEntries.styles';

export interface AssistantProfileEntriesProps {
  onOpenProfile(): void;
  onOpenMoments(): void;
  onOpenCodeLibrary(): void;
  onOpenActivity(): void;
  onOpenLonging(): void;
  onOpenSchedule(): void;
}

export default function AssistantProfileEntries({
  onOpenProfile, onOpenMoments, onOpenCodeLibrary, onOpenActivity, onOpenLonging, onOpenSchedule,
}: AssistantProfileEntriesProps) {
  const styles = useThemedStyles(createAssistantProfileEntriesStyles);
  const entries = [
    { title: '个人', onPress: onOpenProfile },
    { title: '时刻', onPress: onOpenMoments },
    { title: '作品库', onPress: onOpenCodeLibrary },
    { title: '最近活动', onPress: onOpenActivity },
    { title: '思念引擎', onPress: onOpenLonging },
    { title: '日程安排', onPress: onOpenSchedule },
  ];
  return <ThemedSurface variant="card" style={styles.card}>
    {entries.map(({ title, onPress }, index) => <Pressable key={title}
      accessibilityRole="button" accessibilityLabel={title} onPress={onPress}
      style={[styles.entry, index < entries.length - 1 && styles.firstEntry]}>
      <Text style={styles.entryTitle}>{title}</Text>
    </Pressable>)}
  </ThemedSurface>;
}
