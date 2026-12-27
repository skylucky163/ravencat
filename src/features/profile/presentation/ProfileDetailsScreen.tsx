import React, { useEffect } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useThemedStyles } from '@shared/theme';
import { Button, ProfileDetailsList, UserAvatar } from '@shared/ui';
import NavigationHeader from '@shared/ui/NavigationHeader';
import { USER_PROFILE_FIELDS, type UserProfileField } from '../domain/UserProfileField';
import type { UserProfile } from '../domain/UserProfile';
import { PROFILE_FIELD_LABELS, profileFieldValue } from './profileFieldDraft';
import { useCurrentUserProfile } from './useCurrentUserProfile';
import { useProfileAvatar } from './useProfileAvatar';
import { createProfileDetailsStyles } from './ProfileDetails.styles';

/** Feature 只报告待提交状态，Stack 的返回和手势裁决由 Host 装配。 */
export interface ProfileNavigationState { dirty: boolean; flush(): Promise<boolean> }

interface Props {
  onBack(): void;
  onOpenField(field: UserProfileField): void;
  onNavigationStateChange(state: ProfileNavigationState): void;
}

function ProfileDetailsContent({ profile, onBack, onOpenField, onNavigationStateChange }: Props & { profile: UserProfile }) {
  const avatar = useProfileAvatar(profile);
  useEffect(() => { onNavigationStateChange({ dirty: avatar.dirty, flush: avatar.flush }); },
    [avatar.dirty, avatar.flush, onNavigationStateChange]);
  return <ProfileDetailsList
    title="个人资料"
    onBack={onBack}
    avatar={<UserAvatar name={profile.name} avatarUrl={avatar.avatarUri} size="medium" />}
    avatarBusy={avatar.busy}
    onAvatarPress={avatar.onPress}
    rows={USER_PROFILE_FIELDS.map((field) => ({
      key: field,
      label: PROFILE_FIELD_LABELS[field],
      value: profileFieldValue(profile, field),
      onPress: () => onOpenField(field),
    }))}
    error={avatar.error}
    onRetry={avatar.retry}
    onRestore={() => void avatar.restore()}
    note="填写的个人资料会作为你的人设供 AI 交流时参考。修改自动保存，未填写的项目不会加入人设。"
  />;
}

export function ProfileDetailsScreen(props: Props) {
  const styles = useThemedStyles(createProfileDetailsStyles);
  const { profile, error, reload } = useCurrentUserProfile();
  return <SafeAreaView style={styles.screen} edges={['top', 'left', 'right', 'bottom']}>
    {profile ? <ProfileDetailsContent {...props} profile={profile} /> : <>
      <NavigationHeader title="个人资料" onGoBack={props.onBack} />
      {error ? <View style={styles.loading}><Text style={styles.loadingError}>{error}</Text><Button title="重试" onPress={reload} /></View>
        : <ActivityIndicator style={styles.loading} />}
    </>}
  </SafeAreaView>;
}
