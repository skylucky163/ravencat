/** 收藏读取当下的 canonical 单条消息，快照和媒体引用在同一事务成立。 */
import { randomUUID } from 'expo-crypto';
import { databaseCoordinator, type DatabaseTransactionExecutor } from '@platform/persistence';
import { releaseMediaAssetCandidates } from '@features/media';
import { getAssistantDisplayName } from '@features/assistants';
import { getChatDetailAvailableAssistants, getChatDetailCurrentUser } from '../../conversation/application/ChatPresentation';
import { listGroupChats } from '../../group/application/GroupChatManagement';
import { getChatMessageRuntimeDependencies } from '../../messages/application/ChatMessageRuntime';
import { prepareChatAttachments } from '../../messages/application/PrepareChatAttachments';
import { readChatReplyTurn, readChatReplyTurnInSnapshot } from '../../messages/application/ReadChatReplyTurn';
import { getChatMessageActions } from '../../messages/domain/ChatMessageActions';
import { getMessageAttachments, getMessageSticker, getMessageVoice, parseMessageMetadata } from '../../messages/domain/chatMessageMetadata';
import type { StoredChatAttachment } from '../../messages/domain/ChatAttachment';
import type { ChatMessage } from '../../messages/domain/ChatMessage';
import type { ChatFavorite, ChatFavoriteCategory, ChatFavoriteCursor, ChatFavoriteRef, ChatFavoriteSearch, ChatFavoriteSnapshot } from '../domain/ChatFavorite';
import { getChatFavoriteCategory } from '../domain/ChatFavorite';
import { getChatFavoriteRepository } from './ChatFavoriteRuntime';

export async function listChatFavorites(category: ChatFavoriteCategory | null, cursor: ChatFavoriteCursor | null = null, query = '') {
  const [assistants, groups, user] = await Promise.all([getChatDetailAvailableAssistants(), listGroupChats(), getChatDetailCurrentUser()]);
  const text = query.trim().toLowerCase();
  let search: ChatFavoriteSearch | null = null;
  if (text) {
    const matchedAssistants = assistants.filter(item => item.name.toLowerCase().includes(text)
      || getAssistantDisplayName(item).toLowerCase().includes(text));
    search = {
      text, sourceAssistantIds: matchedAssistants.map(item => item.id), authorAgentIds: matchedAssistants.map(item => item.agentId),
      sourceGroupIds: groups.filter(item => item.name.toLowerCase().includes(text)).map(item => item.id),
      includeUserAuthor: user.name.toLowerCase().includes(text),
    };
  }
  const page = await getChatFavoriteRepository().list(category, cursor, search);
  return { ...page, items: decorateFavorites(page.items, assistants, groups, user) };
}

type Assistants = Awaited<ReturnType<typeof getChatDetailAvailableAssistants>>;
type CurrentUser = Awaited<ReturnType<typeof getChatDetailCurrentUser>>;
type FavoriteSource = { sourceName: string; assistantId?: string };

function decorateFavorites(items: ChatFavorite[], assistants: Assistants, groups: Awaited<ReturnType<typeof listGroupChats>>, user: CurrentUser) {
  const byId = new Map(assistants.map(item => [item.id, item]));
  const byAgent = new Map(assistants.map(item => [item.agentId, item]));
  const byGroup = new Map(groups.map(item => [item.id, item]));
  return items.map(item => {
    const { snapshot } = item;
    const source = snapshot.sourceAssistantId ? byId.get(snapshot.sourceAssistantId) : undefined;
    const group = snapshot.sourceGroupId ? byGroup.get(snapshot.sourceGroupId) : undefined;
    const author = snapshot.authorAgentId ? byAgent.get(snapshot.authorAgentId) : undefined;
    // 展示名读取当前资料；AI 或群聊删除后保留收藏时的归属，不改写内容快照。
    return { ...item, sourceName: source ? getAssistantDisplayName(source) : group?.name ?? snapshot.sourceName,
      authorName: snapshot.authorKind === 'user' ? user.name : author ? getAssistantDisplayName(author) : snapshot.authorName };
  });
}

export async function readChatFavoriteGroup(groupId: string) {
  const [items, assistants, groups, user] = await Promise.all([getChatFavoriteRepository().readGroup(groupId),
    getChatDetailAvailableAssistants(), listGroupChats(), getChatDetailCurrentUser()]);
  return decorateFavorites(items, assistants, groups, user);
}

export function getChatFavoriteGroupId(sessionId: string, runId: string) {
  return databaseCoordinator.read({ name: 'chat.favorite-group.lookup', feature: 'chat', priority: 'interactive' },
    db => getChatFavoriteRepository().getGroupId(db, sessionId, runId));
}

async function snapshotFavorite(transaction: DatabaseTransactionExecutor, message: ChatMessage, input: FavoriteSource,
  assistants: Assistants, user: CurrentUser, prepared: Awaited<ReturnType<typeof prepareChatAttachments>>, includeReasoning: boolean) {
  const metadata = parseMessageMetadata(message);
  const sticker = getMessageSticker(message);
  const voice = getMessageVoice(message);
  // 收藏只修改自己持有的数组，消息查询返回值可能共享空附件列表。
  const attachments = prepared ? await prepared.materializeAttachments(transaction) : [...getMessageAttachments(message)] as StoredChatAttachment[];
  if (sticker) attachments.push({ id: `sticker:${sticker.stickerId}`, type: 'image', source: 'gallery',
    mediaAssetId: sticker.mediaAssetId, fileName: sticker.sourceFileName ?? sticker.name,
    mimeType: sticker.mimeType, width: sticker.width, height: sticker.height });
  const assistant = assistants.find(item => message.agentId ? item.agentId === message.agentId : item.id === input.assistantId);
  const sourceAssistant = assistants.find(item => item.id === input.assistantId);
  const snapshot: ChatFavoriteSnapshot = { sourceAssistantId: input.assistantId ?? null, sourceGroupId: input.assistantId ? null : message.sessionId,
    authorAgentId: message.senderType === 'user' ? null : message.agentId ?? assistant?.agentId ?? null,
    sourceName: sourceAssistant ? getAssistantDisplayName(sourceAssistant) : input.sourceName,
    authorName: message.senderType === 'user' ? metadata?.groupChat?.actorName ?? user.name : assistant ? getAssistantDisplayName(assistant) : metadata?.actorName ?? 'AI',
    authorKind: message.senderType as 'user' | 'assistant', messageCreatedAt: message.createdAt,
    text: sticker ? '' : message.text, replyToText: message.replyToText ?? null, attachments, voice };
  const category = getChatFavoriteCategory(snapshot);
  if (includeReasoning && category === 'text' && message.senderType === 'assistant' && message.logicalMessageId) {
    const related = await getChatMessageRuntimeDependencies().messages.getMessagesByLogicalMessageId(message.sessionId, message.logicalMessageId, transaction);
    const reasoningText = related.filter(item => item.senderType === 'reasoning' && item.status === 'sent'
      && item.deliveryStatus !== 'cancelled').map(item => item.text).join('\n\n');
    if (reasoningText) snapshot.reasoningText = reasoningText;
  }
  return { sourceMessageId: message.id, category, snapshot };
}

/** 菜单和搜索结果仅凭收藏身份展示状态。 */
export function listChatFavoriteRefs(messageIds: readonly number[]): Promise<ChatFavoriteRef[]> {
  return getChatFavoriteRepository().listRefsBySources(messageIds);
}

export async function createChatFavorite(input: { messageId: number; sourceName: string; assistantId?: string }): Promise<ChatFavorite> {
  const messages = getChatMessageRuntimeDependencies().messages;
  const original = await messages.getMessageById(input.messageId);
  if (!original) throw new Error('这条消息已被删除');
  if (!getChatMessageActions(original).favorite) throw new Error('这条消息不能收藏');
  const [assistants, user] = await Promise.all([getChatDetailAvailableAssistants(), getChatDetailCurrentUser()]);
  const prepared = await prepareChatAttachments(getMessageAttachments(original));
  let inserted = false;
  try {
    const result = await databaseCoordinator.transaction({ name: 'chat.favorite', feature: 'chat', priority: 'interactive' }, async transaction => {
      const repository = getChatFavoriteRepository();
      const existing = await repository.getBySourceInTransaction(transaction, input.messageId);
      if (existing) return { favorite: existing, inserted: false };
      const message = await messages.getMessageByIdInTransaction(transaction, input.messageId);
      if (!message) throw new Error('这条消息已被删除');
      if (!getChatMessageActions(message).favorite) throw new Error('这条消息不能收藏');
      if (prepared && message.metadataJson !== original.metadataJson) throw new Error('消息附件已变化，请重新收藏');
      const favorite: ChatFavorite = {
        id: randomUUID(), savedAt: new Date().toISOString(),
        ...await snapshotFavorite(transaction, message, input, assistants, user, prepared, true),
      };
      await repository.createInTransaction(transaction, favorite);
      return { favorite, inserted: true };
    });
    inserted = result.inserted;
    return result.favorite;
  } finally {
    await prepared?.finish(inserted);
  }
}

export async function createChatFavoriteGroup(input: FavoriteSource & { sessionId: string; runId: string }) {
  const { sessionId, runId } = input;
  const [original, assistants, user] = await Promise.all([readChatReplyTurn(sessionId, runId),
    getChatDetailAvailableAssistants(), getChatDetailCurrentUser()]);
  const candidates = original.filter(message => getChatMessageActions(message).favorite);
  if (!candidates.length) throw new Error('这轮没有可收藏的消息');
  const prepared: Awaited<ReturnType<typeof prepareChatAttachments>>[] = [];
  let inserted = false;
  try {
    for (const message of candidates) prepared.push(await prepareChatAttachments(getMessageAttachments(message)));
    inserted = await databaseCoordinator.transaction({ name: 'chat.favorite-group.create', feature: 'chat', priority: 'interactive' }, async tx => {
      const repository = getChatFavoriteRepository();
      if (await repository.getGroupId(tx, sessionId, runId)) return false;
      const current = (await readChatReplyTurnInSnapshot(tx, sessionId, runId)).filter(message => getChatMessageActions(message).favorite);
      if (current.length !== candidates.length || current.some((message, index) => message.id !== candidates[index].id
        || (prepared[index] && message.metadataJson !== candidates[index].metadataJson))) throw new Error('这轮回复已变化，请重新收藏');
      const items = [];
      for (const [index, message] of current.entries()) {
        items.push(await snapshotFavorite(tx, message, input, assistants, user, prepared[index], false));
      }
      await repository.createGroupInTransaction(tx, { id: randomUUID(), sessionId, runId, savedAt: new Date().toISOString(), items });
      return true;
    });
  } finally {
    await Promise.all(prepared.map(item => item?.finish(inserted)));
  }
}

export async function removeChatFavorite(id: string): Promise<void> {
  const candidates = await databaseCoordinator.transaction({ name: 'chat.unfavorite', feature: 'chat', priority: 'interactive' },
    transaction => getChatFavoriteRepository().removeInTransaction(transaction, id));
  await releaseMediaAssetCandidates(candidates);
}

export async function removeChatFavoriteGroup(id: string): Promise<void> {
  const candidates = await databaseCoordinator.transaction({ name: 'chat.favorite-group.remove', feature: 'chat', priority: 'interactive' },
    tx => getChatFavoriteRepository().removeGroupInTransaction(tx, id));
  await releaseMediaAssetCandidates(candidates);
}
