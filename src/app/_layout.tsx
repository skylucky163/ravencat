/** Expo Router 根布局；由稳定宿主托管全局生命周期，并用原生 Stack 保留页面实例。 */
import { Stack } from 'expo-router';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import KimiPhoneHost from '@host/KimiPhoneHost';
import StickerProgressNavigationBoundary from '@host/navigation/StickerProgressNavigationBoundary';
import ChatCodeNavigationBoundary from '@host/navigation/ChatCodeNavigationBoundary';
import ModelManagementNavigationBoundary from '@host/navigation/ModelManagementNavigationBoundary';

export default function RootLayout() {
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <KimiPhoneHost>
        <StickerProgressNavigationBoundary>
        <ChatCodeNavigationBoundary>
        <ModelManagementNavigationBoundary>
        <Stack
          screenOptions={{
            animation: 'slide_from_right',
            contentStyle: { backgroundColor: 'transparent' },
            freezeOnBlur: true,
            headerShown: false,
          }}
        >
          <Stack.Screen name="index" />
          <Stack.Screen name="(tabs)" options={{ animation: 'none' }} />
          {/* 会话身份决定页面唯一性，连续点击不能创建多个相同聊天页。 */}
          <Stack.Screen name="chat/[aiId]/index" dangerouslySingular />
          <Stack.Screen name="chat/groups/[groupId]" dangerouslySingular />
          <Stack.Screen name="chat/code/[previewId]" dangerouslySingular />
          <Stack.Screen name="wallet/index" />
          <Stack.Screen name="auxiliary-models/index" />
          <Stack.Screen name="auxiliary-models/services/index" />
          <Stack.Screen name="auxiliary-models/services/[serviceId]" />
          <Stack.Screen name="auxiliary-models/capabilities/[kind]" />
          <Stack.Screen name="auxiliary-models/models/[modelId]" />
          <Stack.Screen name="ai-request-diagnostics/index" />
          <Stack.Screen name="mcp-tools/index" />
          <Stack.Screen name="web-search/index" />
          <Stack.Screen name="mcp-tools/new" />
          <Stack.Screen name="mcp-tools/[serverId]" />
          <Stack.Screen name="memory/index" />
          <Stack.Screen name="memory/settings" />
          <Stack.Screen name="memory/edit" />
          <Stack.Screen name="memory/trigger" />
          <Stack.Screen name="prompt-center/index" />
          <Stack.Screen name="data-management" />
          <Stack.Screen name="ai-recycle-bin" />
          <Stack.Screen name="profile" />
          <Stack.Screen name="assistants/[aiId]" dangerouslySingular />
          <Stack.Screen name="assistants/[aiId]/works" dangerouslySingular />
          <Stack.Screen name="assistants/[aiId]/edit" dangerouslySingular />
          <Stack.Screen name="assistants/[aiId]/edit/[field]" />
          <Stack.Screen name="assistants/[aiId]/moments" dangerouslySingular />
          <Stack.Screen name="assistants/[aiId]/model-settings" dangerouslySingular />
          <Stack.Screen name="assistants/[aiId]/chat-settings" dangerouslySingular />
          <Stack.Screen name="assistants/[aiId]/call-settings" dangerouslySingular />
          <Stack.Screen name="assistants/[aiId]/context-settings" dangerouslySingular />
          <Stack.Screen name="favorites" />
          <Stack.Screen name="mail/index" />
          <Stack.Screen name="mail/compose" />
          <Stack.Screen name="mail/[threadId]" dangerouslySingular />
          <Stack.Screen name="profile/[field]" />
          <Stack.Screen name="moments/publish" />
          <Stack.Screen name="moments/edit" />
          <Stack.Screen name="moments/settings" />
          <Stack.Screen name="moments/inbox" dangerouslySingular />
          <Stack.Screen name="moments/[momentId]" dangerouslySingular />
          <Stack.Screen name="raven-cat/index" />
          <Stack.Screen name="raven-cat/schedules" />
          <Stack.Screen name="raven-cat/proactive-life" />
          <Stack.Screen name="raven-cat/floating-interaction" />
          <Stack.Screen name="raven-cat/system-access" />
          <Stack.Screen name="appearance" />
          <Stack.Screen name="bubble-skins" />
          <Stack.Screen name="bubble-skin" />
          <Stack.Screen name="add-ai" />
          <Stack.Screen name="navigation-error" options={{ animation: 'fade' }} />
          <Stack.Screen
            name="calls/[callId]"
            options={{ animation: 'none', presentation: 'card' }}
          />
        </Stack>
        </ModelManagementNavigationBoundary>
        </ChatCodeNavigationBoundary>
        </StickerProgressNavigationBoundary>
      </KimiPhoneHost>
    </GestureHandlerRootView>
  );
}
