import React from 'react';
import { Text, TouchableOpacity, View } from 'react-native';
import { ChevronRight } from 'lucide-react-native';
import { ThemedSurface, useTheme, useThemedStyles } from '@shared/theme';
import { createStyles } from './CompanionSettingsShared.styles';

export default function CompanionEntryCard({ title, hint, onPress }: {
  title: string;
  hint: string;
  onPress: () => void;
}) {
  const theme = useTheme();
  const styles = useThemedStyles(createStyles);
  return (
    <ThemedSurface variant="card" style={styles.entrySurface}>
      <TouchableOpacity
        style={styles.entryPressable}
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={title}
      >
        <View style={styles.featureCopy}>
          <Text style={styles.entryTitle}>{title}</Text>
          <Text style={styles.entryHint}>{hint}</Text>
        </View>
        <ChevronRight size={20} color={theme.colors.text.tertiary} />
      </TouchableOpacity>
    </ThemedSurface>
  );
}
