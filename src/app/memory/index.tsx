/** 记忆管理页的路由适配。 */
import { type Href, useLocalSearchParams, useRouter } from 'expo-router';
import { MemoryScreen } from '@features/memory';
export default function MemoryRoute() {
  const router = useRouter();
  const params = useLocalSearchParams<{ assistantId?: string | string[]; openPanel?: string | string[] }>();
  const assistantId = Array.isArray(params.assistantId) ? params.assistantId[0] : params.assistantId;
  const openPanel = Array.isArray(params.openPanel) ? params.openPanel[0] : params.openPanel;
  const autoOpenAssistantId = openPanel === '1' ? assistantId?.trim() || undefined : undefined;
  return <MemoryScreen
    autoOpenAssistantId={autoOpenAssistantId}
    onBack={() => router.back()}
    onOpenSettings={(assistantId) => router.push({ pathname: '/memory/settings', params: { assistantId } } as Href)}
    onCreateMemory={(assistantId) => router.push({ pathname: '/memory/edit', params: { assistantId } } as Href)}
    onEditMemory={(assistantId, memoryId) => router.push({ pathname: '/memory/edit', params: { assistantId, memoryId } } as Href)}
    onOpenTrigger={(assistantId, triggerId) => router.push({ pathname: '/memory/trigger', params: { assistantId, triggerId } } as Href)}
  />;
}
