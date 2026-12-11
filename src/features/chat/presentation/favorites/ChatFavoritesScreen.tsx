/** 收藏内容与媒体使用独立快照，归属名称读取当前目录。 */
import React, { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Keyboard, Modal, Pressable, ScrollView, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect } from '@react-navigation/native';
import { ChevronDown, ChevronUp, Search, StarOff, X } from 'lucide-react-native';
import { ThemedSurface, useTheme, useThemedStyles } from '@shared/theme';
import { AppTextInput, KeyboardAvoidingContainer, showAppDialog } from '@shared/ui';
import NavigationHeader from '@shared/ui/NavigationHeader';
import { listChatFavorites, readChatFavoriteGroup, removeChatFavorite, removeChatFavoriteGroup } from '../../favorites/application/ChatFavorites';
import type { ChatFavoriteListItem, ChatFavoriteCategory, ChatFavoriteCursor } from '../../favorites/domain/ChatFavorite';
import { voiceMessagePlaybackCoordinator } from '../../messages/application/VoiceMessagePlaybackCoordinator';
import ImageAttachmentCard from '../messages/MessageBubble/ImageAttachmentCard';
import AttachmentCard from '../messages/MessageBubble/AttachmentCard';
import VoiceMessageCard from '../messages/MessageBubble/VoiceMessageCard';
import FilePreview from '../messages/FilePreview';
import type { PreviewFileHandler } from '../messages/MessageBubble/MessageBubbleContent';
import { createFavoriteStyles } from './ChatFavoritesScreen.styles';

const FILTERS: { category: ChatFavoriteCategory | null; label: string }[] = [
  { category: null, label: '全部' }, { category: 'text', label: '文本' }, { category: 'audio', label: '音频' },
  { category: 'image', label: '图片' }, { category: 'file', label: 'txt/md' },
];

export default function ChatFavoritesScreen({ onBack }: { onBack(): void }) {
  const theme = useTheme();
  const styles = useThemedStyles(createFavoriteStyles);
  const [category, setCategory] = useState<ChatFavoriteCategory | null>(null);
  const [items, setItems] = useState<ChatFavoriteListItem[]>([]);
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState<ChatFavoriteCursor | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<ChatFavoriteListItem | null>(null);
  const [groupItems, setGroupItems] = useState<ChatFavoriteListItem[]>([]);
  const [reasoningExpanded, setReasoningExpanded] = useState(false);
  const [file, setFile] = useState<Parameters<PreviewFileHandler>[0] | null>(null);
  const requestVersion = useRef(0);
  const detailRequest = useRef(0);
  const detailScroll = useRef<ScrollView>(null);
  const didPositionGroup = useRef(false);
  const busy = useRef(false);
  const refreshFocusedList = useRef<(() => Promise<void>) | null>(null);
  const load = useCallback(async (nextCursor: ChatFavoriteCursor | null) => {
    if (nextCursor && busy.current) return;
    const version = nextCursor ? requestVersion.current : ++requestVersion.current;
    busy.current = true; setLoading(true); setError(null);
    if (!nextCursor) { setItems([]); setCursor(null); }
    try {
      const page = await listChatFavorites(category, nextCursor, query);
      if (version !== requestVersion.current) return;
      setItems(previous => nextCursor ? [...previous, ...page.items] : page.items);
      setCursor(page.nextCursor);
    } catch (failure) {
      if (version === requestVersion.current) setError(failure instanceof Error ? failure.message : '收藏加载失败');
    } finally {
      if (version === requestVersion.current) { busy.current = false; setLoading(false); }
    }
  }, [category, query]);
  useFocusEffect(useCallback(() => {
    const refresh = () => load(null);
    refreshFocusedList.current = refresh;
    void refresh();
    return () => {
      refreshFocusedList.current = null;
      ++requestVersion.current; busy.current = false;
      // 失焦时释放此页面持有的预览，避免原生 Modal 遮住新的宿主路由。
      setItems([]); setCursor(null); setSelected(null); setFile(null);
      void voiceMessagePlaybackCoordinator.stop();
    };
  }, [load]));

  const remove = (favorite: ChatFavoriteListItem) => showAppDialog({ title: '取消收藏',
    message: favorite.group ? '确定要取消收藏这一整轮回复吗？' : '确定要取消收藏这条消息吗？', buttons: [
    { text: '取消', style: 'cancel' }, { text: '取消收藏', style: 'destructive', onPress: async () => {
      try {
        await voiceMessagePlaybackCoordinator.stop();
        if (favorite.group) await removeChatFavoriteGroup(favorite.group.id);
        else await removeChatFavorite(favorite.id);
        // 删除等待媒体清理期间，列表可能已切到其他关键词或分类。
        const refresh = refreshFocusedList.current;
        if (!refresh) return;
        setSelected(current => current?.id === favorite.id ? null : current);
        await refresh();
      } catch (failure) { showAppDialog({ title: '取消收藏失败', message: failure instanceof Error ? failure.message : '无法取消收藏', tone: 'error' }); }
    } },
  ] });
  const closeDetails = () => { ++detailRequest.current; setSelected(null); void voiceMessagePlaybackCoordinator.stop(); };
  const openDetails = async (favorite: ChatFavoriteListItem) => {
    const request = ++detailRequest.current;
    try {
      const entries = favorite.group ? await readChatFavoriteGroup(favorite.group.id) : [];
      if (detailRequest.current !== request) return;
      if (favorite.group && !entries.length) throw new Error('这组收藏已被移除');
      didPositionGroup.current = false;
      setGroupItems(entries);
      setReasoningExpanded(false);
      setSelected(favorite);
    } catch (error) {
      if (detailRequest.current === request) showAppDialog({ title: '无法打开收藏', message: error instanceof Error ? error.message : String(error), tone: 'error' });
    }
  };
  const audio = (favorite: ChatFavoriteListItem) => favorite.snapshot.voice ? <VoiceMessageCard
    playbackTarget={{ kind: 'favorite', id: favorite.id }} voice={favorite.snapshot.voice}
    transcript={favorite.snapshot.text} isTranscriptExpanded={false} isMe={false}
    foregroundColor={theme.colors.text.primary} /> : null;
  const renderItem = ({ item }: { item: ChatFavoriteListItem }) => <ThemedSurface variant="card" style={styles.card}>
    <View style={styles.cardHeader}>
      <TouchableOpacity style={{ flex: 1 }} accessibilityRole="button" accessibilityLabel="查看收藏详情" onPress={() => openDetails(item)}>
        <Text style={styles.author}>{item.authorName} · {item.snapshot.authorKind === 'user' ? '用户' : 'AI'}</Text>
        <Text style={styles.meta}>来自 {item.sourceName}{item.group ? item.group.summary ? ` · 整轮回复 · ${item.group.count} 条` : ' · 来自整轮收藏' : ''}</Text>
      </TouchableOpacity>
      {!item.group ? <TouchableOpacity style={styles.remove} accessibilityRole="button" accessibilityLabel="取消收藏" onPress={() => remove(item)}>
        <StarOff size={20} color={theme.colors.icon.secondary} />
      </TouchableOpacity> : null}
    </View>
    <Pressable onPress={() => openDetails(item)} accessibilityRole="button" accessibilityLabel="查看收藏内容">
      {item.snapshot.text ? <Text numberOfLines={4} style={styles.text}>{item.snapshot.text}</Text> : null}
      {item.category === 'file' ? <Text style={styles.text}>{item.snapshot.attachments.filter(attachment => attachment.type === 'file').map(attachment => attachment.fileName).join('、')}</Text> : null}
    </Pressable>
    {item.category === 'image' ? <ImageAttachmentCard attachment={item.snapshot.attachments[0]} isMe={false} /> : null}
    {audio(item)}
    {item.snapshot.reasoningText ? <Text style={styles.meta}>含思维链</Text> : null}
    <Text style={styles.meta}>收藏于 {new Date(item.savedAt).toLocaleString()}</Text>
  </ThemedSurface>;

  return <SafeAreaView edges={['top', 'left', 'right', 'bottom']} style={styles.page}>
    <NavigationHeader title="收藏" onGoBack={onBack} />
    <KeyboardAvoidingContainer style={styles.body}>
      <View style={styles.searchBar}>
        <Search size={18} color={theme.colors.icon.secondary} />
        <AppTextInput accessibilityLabel="搜索收藏内容" value={query} onChangeText={setQuery}
          placeholder="搜索角色、文字、文件正文或语音关键词" style={styles.searchInput}
          returnKeyType="search" autoCorrect={false} onSubmitEditing={() => Keyboard.dismiss()} />
        {query ? <TouchableOpacity style={styles.clearSearchButton} accessibilityRole="button" accessibilityLabel="清空收藏搜索"
          onPress={() => setQuery('')}><X size={18} color={theme.colors.icon.secondary} /></TouchableOpacity> : null}
      </View>
      <View style={styles.filters}>{FILTERS.map(filter => <TouchableOpacity key={filter.label} accessibilityRole="tab"
        accessibilityState={{ selected: category === filter.category }} onPress={() => setCategory(filter.category)}
        style={[styles.filter, category === filter.category && styles.activeFilter]}>
        <Text style={[styles.filterLabel, category === filter.category && styles.activeFilterLabel]}>{filter.label}</Text>
      </TouchableOpacity>)}</View>
      {error ? <TouchableOpacity onPress={() => { void load(cursor); }}><Text style={styles.error}>{error} · 点击重试</Text></TouchableOpacity> : null}
      <FlatList data={items} renderItem={renderItem} keyExtractor={item => item.id} contentContainerStyle={styles.list}
        keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
        onEndReached={() => { if (cursor && !error) void load(cursor); }} onEndReachedThreshold={0.4}
        ListEmptyComponent={!loading && !error ? <Text style={styles.empty}>{query.trim() ? '没有找到匹配的收藏' : '还没有收藏的消息'}</Text> : null}
        ListFooterComponent={loading ? <ActivityIndicator style={styles.footer} color={theme.colors.brand.primary} /> : null} />
    </KeyboardAvoidingContainer>
    <Modal visible={selected !== null} animationType="slide" onRequestClose={closeDetails}>
      <SafeAreaView edges={['top', 'left', 'right', 'bottom']} style={styles.page}>
        <NavigationHeader title={selected?.group ? '整轮收藏' : '收藏详情'} onGoBack={closeDetails} />
        {selected ? <ScrollView ref={detailScroll} contentContainerStyle={styles.details}>
          <View style={styles.detailsHeader}>
            <Text style={styles.author} numberOfLines={1}>{selected.authorName} · 来自 {selected.sourceName}</Text>
            <TouchableOpacity style={styles.remove} accessibilityRole="button" accessibilityLabel={selected.group ? '取消整轮收藏' : '取消收藏'} onPress={() => remove(selected)}>
              <StarOff size={20} color={theme.colors.icon.secondary} />
            </TouchableOpacity>
          </View>
          {!selected.group ? <Text style={styles.meta}>消息时间：{new Date(selected.snapshot.messageCreatedAt).toLocaleString()}</Text> : null}
          <Text style={styles.meta}>收藏时间：{new Date(selected.savedAt).toLocaleString()}</Text>
          {(selected.group ? groupItems : [selected]).map(entry => <View key={entry.id} style={styles.detailEntry}
            onLayout={selected.group && !selected.group.summary && entry.id === selected.id ? event => {
              if (didPositionGroup.current) return;
              didPositionGroup.current = true;
              detailScroll.current?.scrollTo({ y: event.nativeEvent.layout.y, animated: false });
            } : undefined}>
          {entry.snapshot.replyToText ? <Text selectable style={[styles.meta, styles.quote]}>{entry.snapshot.replyToText}</Text> : null}
          {entry.snapshot.reasoningText ? <View style={styles.reasoning}>
            <TouchableOpacity style={styles.reasoningHeader} accessibilityRole="button"
              accessibilityLabel={reasoningExpanded ? '收起思维链' : '展开思维链'} accessibilityState={{ expanded: reasoningExpanded }}
              onPress={() => setReasoningExpanded(value => !value)}>
              <Text style={styles.meta}>思维链</Text>
              {reasoningExpanded ? <ChevronUp size={18} color={theme.colors.icon.secondary} /> : <ChevronDown size={18} color={theme.colors.icon.secondary} />}
            </TouchableOpacity>
            {reasoningExpanded ? <Text selectable style={styles.reasoningText}>{entry.snapshot.reasoningText}</Text> : null}
          </View> : null}
          {entry.snapshot.text ? <Text selectable style={styles.text}>{entry.snapshot.text}</Text> : null}
          {audio(entry)}
          {entry.snapshot.attachments.map(attachment => <AttachmentCard key={attachment.id} attachment={attachment} isMe={false} onPreview={setFile} />)}
          </View>)}
        </ScrollView> : null}
      </SafeAreaView>
    </Modal>
    <Modal visible={file !== null} animationType="slide" onRequestClose={() => setFile(null)}>
      {file ? <FilePreview {...file} onBack={() => setFile(null)} /> : null}
    </Modal>
  </SafeAreaView>;
}
