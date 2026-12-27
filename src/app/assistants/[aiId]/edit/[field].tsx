/** 单个 AI 资料字段编辑页；无效字段返回同一 AI 的资料列表。 */
import { Redirect, type Href, useLocalSearchParams } from 'expo-router';
import { isAssistantProfileField } from '@features/assistants';
import AssistantProfileRouteContent from '@host/navigation/AssistantProfileRouteContent';

export default function AssistantProfileFieldRoute() {
  const params = useLocalSearchParams<{ aiId?: string | string[]; field?: string | string[] }>();
  const aiId = Array.isArray(params.aiId) ? params.aiId[0] : params.aiId;
  const field = Array.isArray(params.field) ? params.field[0] : params.field;
  if (!aiId) return <Redirect href={'/conversations' as Href} />;
  if (!isAssistantProfileField(field)) return <Redirect href={`/assistants/${encodeURIComponent(aiId)}/edit` as Href} />;
  return <AssistantProfileRouteContent key={`${aiId}:${field}`} aiId={aiId} field={field} />;
}
