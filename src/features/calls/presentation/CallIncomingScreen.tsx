import React, { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Phone, PhoneOff, Video } from 'lucide-react-native';
import { getAIAssistantById, type AIProfile } from '@features/assistants';
import { useThemedStyles } from '@shared/theme';
import { CallPresentationSurface } from '@platform/device';
import { acceptCall, endCall, rejectCall } from '../application/lifecycle';
import { loadCallBackgroundUri } from '../application/CallBackgroundSettings';
import type { CallSession } from '../domain/CallSession';
import CallAvatarHeader from './components/CallAvatarHeader';
import CallBackgroundLayer from './components/CallBackgroundLayer';
import CallControls from './components/CallControls';
import { createCallStyles } from './styles';

export default function CallIncomingScreen({ call }: { call: CallSession }) {
  const styles = useThemedStyles(createCallStyles);
  const [profile, setProfile] = useState<AIProfile | null>(null);
  const [backgroundUri, setBackgroundUri] = useState<string | null>(null);
  const [answering, setAnswering] = useState(false);
  const [ending, setEnding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const connecting = answering || call.state === 'connecting' || call.state === 'active';

  useEffect(() => {
    let current = true;
    void Promise.all([getAIAssistantById(call.aiAssistantId), loadCallBackgroundUri(call.aiAssistantId)])
      .then(([assistant, background]) => {
        if (!current) return;
        setProfile(assistant);
        setBackgroundUri(background);
      })
      .catch(failure => console.warn('[Calls] 无法加载来电外观', failure));
    return () => { current = false; };
  }, [call.aiAssistantId]);

  const answer = async () => {
    setError(null);
    setAnswering(true);
    try {
      await acceptCall(call.id);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '接听失败');
    } finally {
      setAnswering(false);
    }
  };

  const decline = async () => {
    setError(null);
    setEnding(true);
    try {
      if (connecting) await endCall(call.id);
      else await rejectCall(call.id);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '结束来电失败');
    } finally {
      setEnding(false);
    }
  };

  // 已准入的通话内容即可交接首帧，头像和背景读取不阻塞接听操作。
  return (
    <CallPresentationSurface callId={call.id} ready style={styles.screen}>
      <CallBackgroundLayer backgroundUri={backgroundUri}>
        <SafeAreaView style={styles.content}>
          <View style={styles.transcriptArea}>
            <CallAvatarHeader
              aiProfile={profile}
              stateText={connecting ? '正在接通' : call.requestedMode === 'voice' ? '语音来电' : '视频来电'}
            />
          </View>
          {error ? <Text style={styles.errorText}>{error}</Text> : null}
          <CallControls actions={[
            { id: 'decline', label: connecting ? '挂断' : '拒接', icon: PhoneOff, disabled: ending, onPress: () => void decline() },
            ...(connecting ? [] : [{
              id: 'answer', label: '接听', icon: call.requestedMode === 'voice' ? Phone : Video,
              active: true, disabled: ending, onPress: () => void answer(),
            }]),
          ]} />
        </SafeAreaView>
      </CallBackgroundLayer>
    </CallPresentationSurface>
  );
}
