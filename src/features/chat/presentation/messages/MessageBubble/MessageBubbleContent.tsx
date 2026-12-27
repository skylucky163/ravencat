/** 消息气泡中的文本、附件与翻译展示协作者。 */

import React, { memo, useMemo } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import Markdown, { MarkdownIt } from 'react-native-markdown-renderer';
import { useMappingHelper } from '@shopify/flash-list';

import type { ChatAttachment } from '@features/chat/messages/domain';
import { isMoonKimiTheme, isPaperNoteTheme } from '@shared/theme';
import type { PresentationTheme } from '@shared/theme';
import AttachmentCard from './AttachmentCard';
import { createMessageBubbleStyles } from './styles';
import { createSelectableMarkdownRenderer } from './selectableMarkdownRenderer';
import { hasMarkdownTableSyntax, shouldRenderMarkdownText, type BubbleVariant } from '../components/chatMessageRenderUtils';

export type BubbleStyles = ReturnType<typeof createMessageBubbleStyles>;
export type BubbleTranslation = {
  text: string;
  sourceLabel: string;
};
export type PreviewFileHandler = (params: {
  fileUri: string;
  fileName: string;
  mimeType?: string | null;
}) => void;

const WIDE_MARKDOWN_BLOCK_PATTERN = /(^\s*[-*+]\s)|(^\s*\d+\.\s)/m;
const STREAMING_REASONING_PREVIEW_LENGTH = 4096;
const SHARED_MARKDOWN_IT = MarkdownIt({ typographer: true, linkify: true });
const COMMON_PLAIN_TEXT_STYLE = {
  flexWrap: 'wrap',
  flexShrink: 0,
} as const;

/** Moon Kimi 主题下 AI 正文的段落间距，Markdown 与纯文本两条渲染路径共用。 */
export const MOON_KIMI_AI_PARAGRAPH_SPACING = 24;

export function shouldUseWideMarkdownLayout(text: string | null | undefined): boolean {
  const rawText = String(text || '');
  return WIDE_MARKDOWN_BLOCK_PATTERN.test(rawText) || hasMarkdownTableSyntax(rawText);
}

export function createMarkdownStylePreset(
  variant: BubbleVariant,
  theme: PresentationTheme,
  bubbleStyles: BubbleStyles,
  useWideLayout: boolean,
  /**
   * 气泡背景由用户上传的 PNG 承担时传 true。
   * 渲染库的样式是浅合并：没在这里给出的 key 会落到库默认值（浅色实底、标号默认黑）。
   */
  customBackground = false,
  textColorOverride?: string
) {
  const baseTextStyle = { ...StyleSheet.flatten(
    variant === 'me' ? bubbleStyles.myText :
    variant === 'ai' ? bubbleStyles.aiText :
    variant === 'reasoning' ? bubbleStyles.reasoningText :
    bubbleStyles.systemText
  ), ...(textColorOverride && { color: textColorOverride }) };
  const baseFontSize = typeof baseTextStyle.fontSize === 'number' ? baseTextStyle.fontSize : 15;
  const baseLineHeight = typeof baseTextStyle.lineHeight === 'number'
    ? baseTextStyle.lineHeight
    : baseFontSize + 6;
  const isMeVariant = variant === 'me';
  const usesUserBubbleColors = isMeVariant && !isPaperNoteTheme(theme);
  const userCodeBackground = theme.effects.glass.enabled
    ? 'rgba(255, 255, 255, 0.22)'
    : theme.colors.brand.onPrimary;

  const isMoonKimiAiVariant =
    isMoonKimiTheme(theme) && (variant === 'ai' || variant === 'reasoning');

  // DIY 背景是用户上传的图片，主题色和它没有任何关系：自绘实底会直接盖住图片，
  // 还会和正文色撞出低对比（白字压在浅色代码底上）。此时填充全部归零，
  // 所有可读性只从该侧正文色推导——正文色由气泡自己决定，Markdown 不应另立一套颜色。
  const textColor = baseTextStyle.color;
  const ruleColor = customBackground ? textColor : theme.colors.border.default;
  const codeInlineFill = customBackground
    ? 'transparent'
    : (usesUserBubbleColors ? userCodeBackground : theme.colors.surface.muted);
  const codeBlockFill = customBackground
    ? 'transparent'
    : (usesUserBubbleColors ? userCodeBackground : theme.colors.background.screen);
  const codeBlockColor = customBackground
    ? textColor
    : (usesUserBubbleColors && theme.effects.glass.enabled
      ? theme.colors.brand.onPrimary
      : theme.colors.text.primary);
  const linkColor = customBackground
    ? textColor
    : (usesUserBubbleColors ? theme.colors.brand.onPrimary : theme.colors.brand.primary);
  const quoteColor = customBackground
    ? textColor
    : (usesUserBubbleColors ? theme.colors.brand.onPrimary : theme.colors.text.secondary);
  const tableHeaderFill = customBackground ? 'transparent' : theme.colors.surface.muted;

  // 库的删除线/下划线规则只给装饰线、不给颜色，文字会落到平台默认黑。
  // 逐字标号（·、1.）同理：渲染库只给它们边距和行高。给出这些 key 会整体替换库默认，
  // 所以列表标号必须连库的 marginLeft/marginRight/lineHeight 一起复刻。仅 DIY 背景需要。
  const customBackgroundOverrides = customBackground
    ? {
        strikethrough: { color: textColor, textDecorationLine: 'line-through' as const },
        u: { color: textColor, textDecorationLine: 'underline' as const },
        listUnorderedItemIcon: { color: textColor, marginLeft: 10, marginRight: 10, lineHeight: 24 },
        listOrderedItemIcon: { color: textColor, marginLeft: 10, marginRight: 10, lineHeight: 24 },
      }
    : {};

  return {
    root: {
      width: useWideLayout ? '100%' : undefined,
      maxWidth: '100%',
      // 顶级 block 间距由 root 的 rowGap 统一承担：block 之间有间距，最后一个 block 后面没有间距。
      // 不用负 margin 抵消末块底距——最后一个 block 的类型不可预知（可能是标题/列表/引用/代码块等）。
      rowGap: isMoonKimiAiVariant ? MOON_KIMI_AI_PARAGRAPH_SPACING : 0,
      marginBottom: 0,
    },
    text: {
      ...baseTextStyle,
      flexWrap: 'wrap',
      flexShrink: 1,
      lineHeight: baseLineHeight,
    },
    // 单个 block 自身不承担尾部间距；paragraph 也可能嵌套在 list item / blockquote 内部，
    // 统一归零可以避免嵌套结构出现巨大行距。
    paragraph: {
      ...baseTextStyle,
      flexDirection: 'row',
      alignItems: 'flex-start',
      flexWrap: 'wrap',
      width: useWideLayout ? '100%' : undefined,
      marginBottom: 0,
      marginTop: 0,
    },
    // 渲染库的列表容器 key 是 list / listUnordered / listOrdered，没有 bullet_list / ordered_list；
    // 项目符号与序号在 listUnorderedItemIcon / listOrderedItemIcon。
    list: {
      marginBottom: 0,
      marginTop: 0,
    },
    // 渲染库对样式只做浅合并，这里出现的 key 会整体替换库默认；库默认带 marginBottom 的
    // 块级容器（pre / htmlBlock 等）在此显式归零，顶级间距统一由 root.rowGap 负责。
    pre: {
      marginBottom: 0,
    },
    htmlBlock: {
      marginBottom: 0,
    },
    // 细分隔线，替代渲染库默认的粗灰线
    hr: {
      height: 1,
      backgroundColor: ruleColor,
      marginVertical: theme.spacing.sm,
    },
    listItem: {
      // 让列表正文参与气泡的宽度测量，再按序号占用后的空间伸缩。
      flexGrow: 1,
      flexShrink: 1,
      minWidth: 0,
    },
    listUnorderedItemText: {
      ...baseTextStyle,
      flexWrap: 'wrap',
      flexShrink: 0,
    },
    listOrderedItemText: {
      ...baseTextStyle,
      flexWrap: 'wrap',
      flexShrink: 0,
    },
    table: {
      width: '100%',
      maxWidth: '100%',
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: ruleColor,
      marginBottom: 0,
    },
    tableHeader: {
      backgroundColor: tableHeaderFill,
    },
    tableHeaderCell: {
      flex: 1,
      minWidth: 0,
      paddingVertical: 4,
      paddingHorizontal: 6,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: ruleColor,
      fontWeight: '600' as const,
    },
    tableRow: {
      flexDirection: 'row',
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderColor: ruleColor,
    },
    tableRowCell: {
      flex: 1,
      minWidth: 0,
      paddingVertical: 4,
      paddingHorizontal: 6,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: ruleColor,
    },
    strong: { ...baseTextStyle, fontWeight: '700' as const },
    em: { ...baseTextStyle, fontStyle: 'italic' as const },
    heading1: { ...baseTextStyle, fontSize: baseFontSize + 6, fontWeight: '700' as const },
    heading2: { ...baseTextStyle, fontSize: baseFontSize + 4, fontWeight: '700' as const },
    heading3: { ...baseTextStyle, fontSize: baseFontSize + 2, fontWeight: '700' as const },
    heading4: { ...baseTextStyle, fontWeight: '700' as const },
    heading5: { ...baseTextStyle, fontWeight: '700' as const },
    heading6: { ...baseTextStyle, fontWeight: '700' as const },
    // 渲染库对样式只做浅合并，标题容器 key 不覆盖就会保留库默认的
    // marginTop: 24 / marginBottom: 16，导致含标题的消息上下多出一截空白；
    // 与 paragraph 一样归零，顶级间距统一由 root.rowGap 负责。
    headingContainer: {
      marginTop: 0,
      marginBottom: 0,
    },
    // h1/h2 容器默认带 paddingBottom 和底部分隔线，聊天气泡里不需要。
    heading1Container: {},
    heading2Container: {},
    link: {
      ...baseTextStyle,
      color: linkColor,
      textDecorationLine: 'underline',
    },
    blockquote: {
      ...baseTextStyle,
      color: quoteColor,
      borderLeftColor: customBackground
        ? ruleColor
        : (usesUserBubbleColors ? theme.colors.brand.onPrimary : theme.colors.border.default),
      borderLeftWidth: 3,
      paddingLeft: 8,
      marginLeft: 0,
      marginBottom: 0,
    },
    // 代码只保留等宽与留白等语义，不在 DIY 背景上铺色块。
    codeInline: {
      ...baseTextStyle,
      fontFamily: 'monospace',
      backgroundColor: codeInlineFill,
      paddingHorizontal: 4,
      paddingVertical: 2,
      borderRadius: theme.radius.sm,
    },
    codeBlock: {
      fontFamily: 'monospace',
      fontSize: 14,
      lineHeight: 20,
      color: codeBlockColor,
      backgroundColor: codeBlockFill,
      padding: theme.spacing.sm,
      borderRadius: theme.radius.md,
      marginBottom: 0,
      width: 200,
      maxWidth: '100%' as const,
    },
    ...customBackgroundOverrides,
  };
}

type MarkdownStylePreset = ReturnType<typeof createMarkdownStylePreset>;
type TextStyleProp = React.ComponentProps<typeof Text>['style'];

/**
 * 纯文本按“连续两个及以上换行”划分段落；单个换行是用户主动输入的普通换行，不算段落分隔。
 * 首尾的空段落（由开头/结尾的连续换行产生）被丢弃，避免渲染出无内容的尾部空白。
 */
export function splitPlainTextParagraphs(text: string): string[] {
  return text.split(/\n{2,}/).filter((paragraph) => paragraph.length > 0);
}

const PlainTextBubbleText = memo(function PlainTextBubbleText({
  text,
  textStyle,
  paragraphSpacing,
  selectable,
}: {
  text: string;
  textStyle: TextStyleProp;
  paragraphSpacing?: number | null;
  selectable: boolean;
}) {
  // 纯文本路径没有 Markdown 段落概念，moonKimi 下按连续换行手动分段以获得相同的段落间距。
  // 段间距由父容器 rowGap 统一承担，最后一个段落自然没有尾部间距，也不需要“最后一段不加 margin”的特例。
  // 可选思维链保留原文换行在同一个 Text 中，避免段落切断 Android 选区。
  if (paragraphSpacing && !selectable) {
    const paragraphs = splitPlainTextParagraphs(text);
    if (paragraphs.length > 1) {
      return (
        <View style={{ rowGap: paragraphSpacing }}>
          {paragraphs.map((paragraph, index) => (
            <Text key={index} selectable={selectable} style={textStyle}>
              {paragraph}
            </Text>
          ))}
        </View>
      );
    }
  }

  return <Text selectable={selectable} style={textStyle}>{text}</Text>;
}, (previous, next) => (
  previous.text === next.text
  && previous.textStyle === next.textStyle
  && previous.paragraphSpacing === next.paragraphSpacing
  && previous.selectable === next.selectable
));

const MarkdownBubbleText = memo(function MarkdownBubbleText({
  text,
  markdownStyle,
  selectable,
}: {
  text: string;
  markdownStyle: MarkdownStylePreset;
  selectable: boolean;
}) {
  const selectableRenderer = useMemo(
    () => selectable ? createSelectableMarkdownRenderer(markdownStyle) : undefined,
    [markdownStyle, selectable]
  );
  if (selectableRenderer) {
    return <Markdown markdownit={SHARED_MARKDOWN_IT} renderer={selectableRenderer}>{text}</Markdown>;
  }
  return (
    <Markdown
      style={markdownStyle}
      markdownit={SHARED_MARKDOWN_IT}
    >
      {text}
    </Markdown>
  );
}, (previous, next) => (
  previous.text === next.text
  && previous.markdownStyle === next.markdownStyle
  && previous.selectable === next.selectable
));

export const BubbleTextContent = memo(function BubbleTextContent({
  hasTextContent,
  shouldUseMarkdown,
  text,
  markdownStyles,
  plainTextStyle,
  paragraphSpacing,
  selectable = false,
  streamingReasoning = false,
}: {
  hasTextContent: boolean;
  /** 未指定时由已挂载的正文识别格式。 */
  shouldUseMarkdown?: boolean;
  text: string;
  markdownStyles: MarkdownStylePreset | null;
  plainTextStyle: TextStyleProp;
  paragraphSpacing?: number | null;
  /** 思维链让 Android 原生文本选择拥有长按与复制菜单。 */
  selectable?: boolean;
  streamingReasoning?: boolean;
}) {
  if (!hasTextContent) {
    return null;
  }

  if (streamingReasoning && text.length > STREAMING_REASONING_PREVIEW_LENGTH) {
    // 生成时只让原生视图排版最近一段，完整内容随原消息定稿展示。
    const start = text.length - STREAMING_REASONING_PREVIEW_LENGTH;
    const codeUnit = text.charCodeAt(start);
    const previewStart = codeUnit >= 0xDC00 && codeUnit <= 0xDFFF ? start + 1 : start;
    return (
      <View>
        <Text style={plainTextStyle}>生成中，仅显示最近内容</Text>
        <PlainTextBubbleText text={text.slice(previewStart)} textStyle={plainTextStyle} selectable={selectable} />
      </View>
    );
  }

  return !streamingReasoning && markdownStyles && (shouldUseMarkdown ?? shouldRenderMarkdownText(text)) ? (
    <MarkdownBubbleText
      text={text}
      markdownStyle={markdownStyles}
      selectable={selectable}
    />
  ) : (
    <PlainTextBubbleText
      text={text}
      textStyle={plainTextStyle}
      paragraphSpacing={paragraphSpacing}
      selectable={selectable}
    />
  );
}, (previous, next) => (
  previous.hasTextContent === next.hasTextContent
  && previous.shouldUseMarkdown === next.shouldUseMarkdown
  && previous.text === next.text
  && previous.markdownStyles === next.markdownStyles
  && previous.plainTextStyle === next.plainTextStyle
  && previous.paragraphSpacing === next.paragraphSpacing
  && previous.selectable === next.selectable
  && previous.streamingReasoning === next.streamingReasoning
));

export const BubbleAttachmentList = memo(function BubbleAttachmentList({
  attachments,
  hasTextContent,
  isMe,
  onPreviewFile,
  onAttachmentLongPress,
  styles,
}: {
  attachments: ChatAttachment[];
  hasTextContent: boolean;
  isMe: boolean;
  onPreviewFile: PreviewFileHandler;
  onAttachmentLongPress?: (position: { x: number; y: number }) => void;
  styles: BubbleStyles;
}) {
  const { getMappingKey } = useMappingHelper();
  if (!attachments.length) {
    return null;
  }

  return (
    <View style={hasTextContent ? [styles.attachmentsContainer, styles.attachmentsContainerWithText] : styles.attachmentsContainer}>
      {attachments.map((attachment, index) => (
        <View
          key={getMappingKey(attachment.id, index)}
          style={index > 0 ? styles.attachmentItemSpacing : undefined}
        >
          <AttachmentCard attachment={attachment} isMe={isMe} onPreview={onPreviewFile} onAttachmentLongPress={onAttachmentLongPress} />
        </View>
      ))}
    </View>
  );
}, (previous, next) => (
  previous.attachments === next.attachments
  && previous.hasTextContent === next.hasTextContent
  && previous.isMe === next.isMe
  && previous.onPreviewFile === next.onPreviewFile
  && previous.onAttachmentLongPress === next.onAttachmentLongPress
  && previous.styles === next.styles
));

export const TranslationBlock = memo(function TranslationBlock({
  translation,
  isMe,
  onHide,
  styles,
}: {
  translation: BubbleTranslation;
  isMe: boolean;
  onHide?: () => void;
  styles: BubbleStyles;
}) {
  return (
    <View style={[styles.translationCard, isMe ? styles.myTranslationCard : styles.aiTranslationCard]}>
      <Text style={styles.translationText}>{translation.text}</Text>
      <View style={styles.translationMetaRow}>
        <View style={styles.translationCheck}>
          <Text style={styles.translationCheckText}>✓</Text>
        </View>
        <Text style={styles.translationMetaText}>{translation.sourceLabel}</Text>
        <TouchableOpacity
          style={styles.translationHideButton}
          onPress={onHide}
          activeOpacity={0.7}
        >
          <Text style={styles.translationHideText}>隐藏</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}, (previous, next) => (
  previous.translation.text === next.translation.text
  && previous.translation.sourceLabel === next.translation.sourceLabel
  && previous.isMe === next.isMe
  && previous.onHide === next.onHide
  && previous.styles === next.styles
));

export { COMMON_PLAIN_TEXT_STYLE };
