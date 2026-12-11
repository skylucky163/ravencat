/** MCP 工具中心路由适配。 */
import { type Href, useRouter } from 'expo-router';
import { useIsFocused } from '@react-navigation/native';
import { McpToolsCenterScreen } from '@features/mcpTools';

export default function McpToolsRoute() {
  const router = useRouter();
  const isFocused = useIsFocused();
  return (
    <McpToolsCenterScreen
      isFocused={isFocused}
      onBack={() => router.back()}
      onAddServer={() => router.push('/mcp-tools/new' as Href)}
      onOpenServer={(serverId) => {
        router.push(`/mcp-tools/${encodeURIComponent(serverId)}` as Href);
      }}
    />
  );
}
