/** 身份与朋友圈是主页主体，底部入口按固定顺序进入个人与管理区域。 */
import React, { useState } from 'react';
import { Pressable, ScrollView, Text, View, type ImageSourcePropType } from 'react-native';
import { AVATAR_SHAPE } from '@shared/avatar/avatarConstants';
import { ThemedSurface, useThemedStyles } from '@shared/theme';
import { AIAvatar, Button, ImageViewerModal, showAppDialog } from '@shared/ui';
import NavigationHeader from '@shared/ui/NavigationHeader';
import { resolveMediaAsset } from '@features/media';
import { getAssistantDisplayName } from '../../AssistantNickname';
import AssistantProfilePage from './AssistantProfilePage';
import AssistantProfileEntries from './AssistantProfileEntries';
import { createAssistantProfileStyles } from './AssistantProfile.styles';
import AssistantSpaceCover, { DEFAULT_ASSISTANT_SPACE_COVER_SOURCE } from './AssistantSpaceCover';

interface Props {
  aiId: string;
  onBack(): void;
  onEdit(): void;
  onSendMessage(): void;
  onOpenMoments(): void;
  onOpenLonging(): void;
  onOpenActivity(): void;
  onOpenSchedule(): void;
  onOpenCodeLibrary(): void;
}

export default function AssistantProfileScreen({ aiId, onBack, onEdit, onSendMessage, onOpenMoments,
  onOpenLonging, onOpenActivity, onOpenSchedule, onOpenCodeLibrary }: Props) {
  const styles = useThemedStyles(createAssistantProfileStyles);
  const [coverPreview, setCoverPreview] = useState<ImageSourcePropType | null>(null);
  const openCover = (mediaAssetId: string | null) => {
    if (mediaAssetId === null) { setCoverPreview(DEFAULT_ASSISTANT_SPACE_COVER_SOURCE); return; }
    void resolveMediaAsset(mediaAssetId)
      .then(resolved => setCoverPreview({ uri: resolved.localUri }))
      .catch(() => showAppDialog({ title: '无法预览封面', message: '封面图片暂时不可用', tone: 'error' }));
  };
  return <AssistantProfilePage aiId={aiId} title="AI 个人主页" onBack={onBack}>
    {assistant => {
      const displayName = getAssistantDisplayName(assistant);
      return <>
      <NavigationHeader title={`${displayName}的主页`} onGoBack={onBack} />
      <ScrollView style={styles.profileScroll} contentContainerStyle={styles.profileContent} showsVerticalScrollIndicator={false}>
        <Pressable accessibilityRole="button" accessibilityLabel="查看封面" onPress={() => openCover(assistant.profileCoverMediaAssetId)}>
          <AssistantSpaceCover mediaAssetId={assistant.profileCoverMediaAssetId} style={styles.cover} />
        </Pressable>

        <View style={styles.profileBody}>
          <View style={styles.profileAvatar}>
            <AIAvatar name={assistant.name} avatarUrl={assistant.avatar} size="large" shape={AVATAR_SHAPE.circle} />
          </View>
          <View style={styles.nameRow}>
            <Text selectable style={styles.name}>{displayName}</Text>
          </View>
          {assistant.signature.trim() ? <Text selectable style={styles.signature}>{assistant.signature.trim()}</Text> : null}
        </View>

        <View style={styles.profileSections}>
          <AssistantProfileEntries onOpenProfile={onEdit} onOpenMoments={onOpenMoments}
            onOpenCodeLibrary={onOpenCodeLibrary} onOpenActivity={onOpenActivity}
            onOpenLonging={onOpenLonging} onOpenSchedule={onOpenSchedule} />
        </View>
      </ScrollView>

      <ThemedSurface variant="inputBar" cornerRadius={0} style={styles.footer}>
        <Button title="发消息" onPress={onSendMessage} />
      </ThemedSurface>

      <ImageViewerModal visible={coverPreview !== null} sources={[coverPreview]}
        onClose={() => setCoverPreview(null)} />
      </>;
    }}
  </AssistantProfilePage>;
}
