import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Animated, Easing, ScrollView, Text, TouchableOpacity, View } from 'react-native';
import { ChevronDown, ChevronRight, RefreshCw } from 'lucide-react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  aiHttpDiagnostics,
  type AIHttpExchange,
  type AIProtocolRejectionReason,
  type DiagnosticField,
  type HttpDiagnosticErrorCategory,
} from '@platform/ai';
import { copyTextToClipboard, TextSelectionScrollView } from '@platform/device';
import { useTheme, ThemedSurface } from '@shared/theme';
import { Button, EmptyState, ListItem, ModalSheet, ToggleField, showAppDialog } from '@shared/ui';
import NavigationHeader from '@shared/ui/NavigationHeader';
import { createHttpDiagnosticsStyles } from './AIRequestDiagnosticsScreen.styles';

type DiagnosticsSnapshot = Awaited<ReturnType<typeof aiHttpDiagnostics.getSnapshot>>;
type DiagnosticsStyles = ReturnType<typeof createHttpDiagnosticsStyles>;
type SummaryRowItem = readonly [string, string];
type SummarySectionData = { title: string; rows: SummaryRowItem[] };

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatTime(time: string): string {
  return new Date(time).toLocaleString();
}

function describeStatus(record: AIHttpExchange): string {
  return record.status === null ? '未收到 HTTP 状态' : `HTTP ${record.status}`;
}

/** 列表与第一层只展示主机与主路径，剥离 query 和 fragment。 */
function formatHostPath(rawUrl: string): string {
  const withoutFragment = rawUrl.split('#')[0];
  const withoutQuery = withoutFragment.split('?')[0];
  const match = /^https?:\/\/([^/]+)(\/.*)?$/i.exec(withoutQuery);
  if (!match) return '[无效 URL]';
  const authority = match[1];
  const host = authority.slice(authority.lastIndexOf('@') + 1);
  return `${host}${match[2] ?? ''}`;
}

const ERROR_CATEGORY_LABELS: Record<HttpDiagnosticErrorCategory, string> = {
  none: '正常',
  http: 'HTTP 拒绝',
  provider_in_200: '接口错误响应',
  network: '网络错误',
  timeout: '请求超时',
  cancelled: '已取消',
  invalid_json: '响应非 JSON',
  missing_message: '缺少回复消息',
  stream_protocol: '流协议错误',
  non_chat: '非对话失败',
  other: '其他失败',
};

function describeErrorCategory(category: HttpDiagnosticErrorCategory): string {
  return `${ERROR_CATEGORY_LABELS[category]}（${category}）`;
}

const PROTOCOL_REJECTION_LABELS: Record<AIProtocolRejectionReason, string> = {
  private_silence_missing_reason: '私聊静默缺少理由',
  private_silence_truncated: '私聊静默被截断',
  private_silence_with_tools: '私聊静默同时调用工具',
  private_silence_partial_marker: '私聊静默标记残缺',
  group_silence_format_invalid: '群聊静默格式非法',
  group_silence_with_tools: '群聊静默同时调用工具',
  group_silence_partial_marker: '群聊静默标记残缺',
  tool_call_in_forced_final_step: '强制收口步骤调用工具',
  tool_call_with_no_exposed_tools: '未暴露工具时调用工具',
  tool_package_not_open_unresolvable: '未拆包工具无法延迟加载',
  empty_final_turn: '最终回合正文与思考均为空',
};

const SAFE_CODE_PATTERN = /^[A-Za-z0-9_.:-]+$/;
const KNOWN_FINISH_REASONS = new Set([
  'stop', 'length', 'tool_calls', 'content_filter', 'function_call', 'refusal',
  'end_turn', 'max_tokens', 'stop_sequence', 'pause_turn',
]);

function isSafeCode(value: unknown, maxLength: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= maxLength && SAFE_CODE_PATTERN.test(value);
}

function describeProtocolRejection(reason: string): string {
  const label = PROTOCOL_REJECTION_LABELS[reason as AIProtocolRejectionReason];
  if (label) return `${label}（${reason}）`;
  return isSafeCode(reason, 64) ? reason : '未识别的协议拒收原因';
}

function formatFinishReason(field: DiagnosticField<string>): string {
  if (field.state !== 'value') return formatField(field);
  return KNOWN_FINISH_REASONS.has(field.value) || isSafeCode(field.value, 64)
    ? field.value : '[结束原因异常，已隐藏]';
}

function formatBooleanField(value: DiagnosticField<boolean> | boolean): string {
  if (typeof value === 'boolean') return value ? '是' : '否';
  return value.state === 'value' ? (value.value ? '是' : '否') : formatField(value);
}

function formatField<T>(field: DiagnosticField<T>): string {
  if (field.state === 'absent') return '未返回该字段';
  if (field.state === 'not_collected') return '未采集';
  if (typeof field.value === 'boolean') return field.value ? 'true' : 'false';
  if (field.value === '') return '（空串）';
  return String(field.value);
}

function yesNo(value: boolean): string {
  return value ? '是' : '否';
}

/** 协议拒收是业务协议裁决，与 HTTP 传输状态分开展示，不能用“正常”概括。 */
function describeRecordOutcome(record: AIHttpExchange): string {
  if (record.summary?.protocolRejection) return '协议拒收';
  return record.summary ? ERROR_CATEGORY_LABELS[record.summary.errorCategory] : record.error ? '有错误' : '无错误';
}

function buildSummarySections(record: AIHttpExchange): SummarySectionData[] {
  const summary = record.summary;
  const errorCategoryText = !summary ? '未采集（旧记录）'
    : summary.protocolRejection && summary.errorCategory === 'none' ? '协议拒收（HTTP 层无错误）'
      : describeErrorCategory(summary.errorCategory);
  const baseRows: SummaryRowItem[] = [
    ['模型', record.model],
    ['传输', record.transport === 'stream' ? '流式' : '非流式'],
    ['接口（不含 query）', formatHostPath(record.url)],
    ['HTTP 状态', describeStatus(record)],
    ['开始时间', formatTime(record.startedAt)],
    ['完成时间', formatTime(record.completedAt)],
    ['耗时', summary ? `${summary.durationMs} ms` : '未采集'],
    ['错误分类', errorCategoryText],
    ['Provider 错误码', !summary ? '未采集' : summary.providerErrorCode === null ? '未返回该字段'
      : isSafeCode(summary.providerErrorCode, 64) ? summary.providerErrorCode : '[错误码异常，已隐藏]'],
    ['协议问题数', String(record.protocolIssues?.length ?? 0)],
  ];
  if (summary?.correlation) {
    baseRows.push(['runId', summary.correlation.runId]);
    baseRows.push(['stepIndex', String(summary.correlation.stepIndex)]);
  }
  if (summary?.protocolRejection) baseRows.push(['协议拒绝原因码', describeProtocolRejection(summary.protocolRejection.reason)]);

  const sections: SummarySectionData[] = [{ title: '基础信息', rows: baseRows }];
  if (!summary || summary.scope === 'non_chat') return sections;

  const req = summary.request;
  sections.push({
    title: '请求思考与参数（实际出站）',
    rows: [
      ['stream', formatField(req.stream)],
      ['reasoning_effort', formatField(req.reasoningEffort)],
      ['reasoning.effort', formatField(req.reasoningObjectEffort)],
      ['reasoning.enabled', formatField(req.reasoningObjectEnabled)],
      ['reasoning.exclude', formatField(req.reasoningObjectExclude)],
      ['thinking.type', formatField(req.thinkingType)],
      ['enable_thinking', formatField(req.enableThinking)],
      ['temperature', formatField(req.temperature)],
      ['top_p', formatField(req.topP)],
      ['max_tokens', formatField(req.maxTokens)],
      ['max_completion_tokens', formatField(req.maxCompletionTokens)],
      ['消息数', formatField(req.messageCount)],
      ['角色（系/用/助/工/其）', req.roleCounts.state === 'value'
        ? `${req.roleCounts.value.system} / ${req.roleCounts.value.user} / ${req.roleCounts.value.assistant} / ${req.roleCounts.value.tool} / ${req.roleCounts.value.other}`
        : formatField(req.roleCounts)],
      ['图片块数', formatField(req.imageCount)],
      ['tools 定义数', formatField(req.toolsCount)],
      ['toolChoiceType', formatField(req.toolChoiceType)],
      ['历史 reasoning_content 数', formatField(req.assistantReasoningContentCount)],
      ['历史 reasoning_details 数', formatField(req.assistantReasoningDetailsCount)],
      ['历史签名/密文消息数', formatField(req.assistantSignatureOrEncryptedCount)],
    ],
  });

  const res = summary.response;
  const responseRows: SummaryRowItem[] = [];
  if (record.transport === 'stream') {
    responseRows.push(
      ['SSE 数据帧数', String(res.sseDataEventCount)],
      ['收到 [DONE]', yesNo(res.sseDoneReceived)],
      ['收到流内错误帧', yesNo(res.streamErrorFrameSeen)],
      ['部分响应', yesNo(res.partialResponse)],
    );
  }
  responseRows.push(
    ['finishReason', formatFinishReason(res.finishReason)],
    ['providerMessageId', res.providerMessageId === null ? '未返回该字段'
      : isSafeCode(res.providerMessageId, 128) ? res.providerMessageId : '[标识异常，已隐藏]'],
    ['正文字符数', formatField(res.contentChars)],
    ['推理字符数', formatField(res.reasoningChars)],
    ['reasoning_content 字段', yesNo(res.hasReasoningContentField)],
    ['reasoning 字段', yesNo(res.hasReasoningField)],
    ['reasoning_details 字段', yesNo(res.hasReasoningDetails)],
    ['签名/密文字段', formatBooleanField(res.hasSignatureOrEncryptedDetail)],
    ['工具调用数', formatField(res.toolCallCount)],
    ['工具调用缺失标志', yesNo(res.toolCallsMissingForFinishReason)],
  );
  sections.push({ title: '响应与工具', rows: responseRows });

  sections.push({
    title: 'Token 用量',
    rows: [
      ['返回 usage', yesNo(res.usageReported)],
      ['prompt_tokens', formatField(res.promptTokens)],
      ['completion_tokens', formatField(res.completionTokens)],
      ['total_tokens', formatField(res.totalTokens)],
      ['cached_tokens', formatField(res.cachedTokens)],
    ],
  });
  return sections;
}

/** 复制文本与第一层摘要行共用同一投影，避免复制版混入正文或原始报错。 */
function buildSafeSummaryText(record: AIHttpExchange): string {
  const lines = ['AI 请求诊断安全摘要（第一层）'];
  for (const section of buildSummarySections(record)) {
    lines.push(`【${section.title}】`);
    for (const [label, value] of section.rows) lines.push(`${label}：${value}`);
  }
  if (!record.summary) lines.push('旧记录未采集摘要');
  else if (record.summary.scope === 'non_chat') lines.push('非对话请求（对话字段不适用）');
  lines.push('正文、思考、工具参数与原始错误文本不在本摘要内。');
  return lines.join('\n');
}

function SummarySection({ title, rows, styles }: {
  title: string;
  rows: SummaryRowItem[];
  styles: DiagnosticsStyles;
}) {
  return <View style={styles.summarySection}>
    <Text style={styles.text}>{title}</Text>
    {rows.map(([label, value]) => <View key={label} style={styles.summaryRow}>
      <Text style={styles.summaryLabel}>{label}</Text>
      <Text style={styles.summaryValue}>{value}</Text>
    </View>)}
  </View>;
}

// 说明性文字的唯一定义处：导航头的问号说明与开启确认弹窗都从这里取，避免同一条事实被写两遍后走样。
const DIAGNOSTICS_COPY = {
  retention: '最近 10 条记录持久保存在本机，超出后删除最旧记录；重启、覆盖更新或清理缓存不会删除记录。诊断只存本机，不进入应用备份，也不自动上传。',
  content: '所有对话请求一视同仁保存详细安全摘要与完整原文（鉴权头不采集，API Key 与 URL 凭据已脱敏）；生图请求保存脱敏后的请求形状与结果分类。',
  sharing: '默认第一层安全摘要适合直接截图或复制给维护者；第二层原文可能含聊天正文、提示词、思考与工具内容，外发前务必自行检查。',
  activation: '只记录开启后发出的请求，不补录历史；关闭开关只停止新增，已有记录保留，手动清空删除记录并保留开关，恢复出厂删除记录并关闭开关。',
  scope: '第一层只做无正文摘要统计；不修改模型请求与响应，不触发额外请求或自动重试。',
} as const;

const HELP_SECTIONS = [
  { title: '保留与边界', body: DIAGNOSTICS_COPY.retention },
  { title: '两层内容与隐私', body: `${DIAGNOSTICS_COPY.content}${DIAGNOSTICS_COPY.sharing}` },
  { title: '何时生效与清除', body: DIAGNOSTICS_COPY.activation },
  { title: '不做的事', body: DIAGNOSTICS_COPY.scope },
];

const BODY_PAGE_SIZE = 4000;

function bodyPageOffset(body: string, offset: number): number {
  // 页边界不能拆开 emoji 等字符的 UTF-16 代理对；只检查边界，不遍历整份正文。
  const previous = body.charCodeAt(offset - 1);
  const current = body.charCodeAt(offset);
  return previous >= 0xD800 && previous <= 0xDBFF && current >= 0xDC00 && current <= 0xDFFF
    ? offset - 1 : offset;
}

function HttpBodySection({ title, body, styles }: {
  title: string;
  body: string;
  styles: DiagnosticsStyles;
}) {
  const theme = useTheme();
  const [expanded, setExpanded] = useState(false);
  const [page, setPage] = useState(0);
  const pageCount = Math.max(1, Math.ceil(body.length / BODY_PAGE_SIZE));
  const Chevron = expanded ? ChevronDown : ChevronRight;
  return <View>
    <TouchableOpacity accessibilityRole="button" accessibilityState={{ expanded }}
      accessibilityLabel={`${title}，${expanded ? '收起' : '展开'}`}
      style={styles.bodyHeader} onPress={() => setExpanded(value => !value)}>
      <Text style={[styles.heading, styles.bodyTitle]}>{title}</Text>
      <Text style={styles.hint}>{expanded ? '收起' : '展开'}</Text>
      <Chevron size={20} color={theme.colors.text.secondary} />
    </TouchableOpacity>
    {expanded ? body.length === 0 ? <Text style={styles.hint}>（空正文）</Text> : <>
      {pageCount > 1 ? <View style={styles.bodyPagination}>
        <Text style={styles.hint}>第 {page + 1} / {pageCount} 页 · 仅分页显示，复制仍为完整正文</Text>
        <View style={styles.actions}>
          <Button title="上一页" variant="text" disabled={page === 0} onPress={() => setPage(page - 1)} />
          <Button title="下一页" variant="text" disabled={page === pageCount - 1} onPress={() => setPage(page + 1)} />
        </View>
      </View> : null}
      {/* 每次只向原生排版提交一页；换页重建滚动区，使阅读和选择回到页首。 */}
      <ScrollView key={page} nestedScrollEnabled style={styles.bodyScroll}>
        <Text selectable style={styles.raw}>{body.slice(
          bodyPageOffset(body, page * BODY_PAGE_SIZE),
          bodyPageOffset(body, Math.min(body.length, (page + 1) * BODY_PAGE_SIZE)),
        )}</Text>
      </ScrollView>
    </> : null}
  </View>;
}

/** 记录详情独立成弹窗；第一层默认摘要，第二层原文确认后展开，关闭弹窗重置展开状态。 */
function ExchangeDetail({ record, active, styles }: {
  record: AIHttpExchange;
  active: boolean;
  styles: DiagnosticsStyles;
}) {
  const [rawExpanded, setRawExpanded] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [copyError, setCopyError] = useState<string | null>(null);
  const theme = useTheme();

  // ModalSheet 关闭动画期间子树可能仍挂载；visible 关闭即收回原文展开，重开恢复第一层。
  useEffect(() => {
    if (!active) setRawExpanded(false);
  }, [active]);

  const copyRaw = (label: string, body: string) => showAppDialog({
    title: `复制${label}`,
    message: `将复制完整${label}，可能包含私密聊天及工具内容。请先检查正文，再决定是否向他人分享。`,
    buttons: [
      { text: '取消', style: 'cancel' },
      { text: `复制${label}`, onPress: () => {
        setCopied(null);
        setCopyError(null);
        try {
          copyTextToClipboard(body);
          setCopied(label);
        } catch (cause) {
          setCopyError(`复制失败：${describeError(cause)}`);
        }
      } },
    ],
  });

  const copySummary = () => {
    setCopied(null);
    setCopyError(null);
    try {
      copyTextToClipboard(buildSafeSummaryText(record));
      setCopied('安全摘要');
    } catch (cause) {
      setCopyError(`复制失败：${describeError(cause)}`);
    }
  };

  const toggleRaw = () => {
    if (rawExpanded) { setRawExpanded(false); return; }
    showAppDialog({
      title: '展开原始请求与响应',
      message: '原文与原始报错可能包含聊天正文、提示词、思考与工具内容，发给他人前请先检查。',
      buttons: [
        { text: '取消', style: 'cancel' },
        { text: '展开查看', onPress: () => { setCopied(null); setCopyError(null); setRawExpanded(true); } },
      ],
    });
  };

  const sections = buildSummarySections(record);

  return <>
    <ScrollView style={styles.detailScroll} contentContainerStyle={styles.detailContent}>
      <Text style={styles.hint}>ID：{record.id}{'\n'}方法：{record.method} · 摘要预览不含正文与原始报错</Text>
      {sections.map(section => <SummarySection key={section.title} title={section.title} rows={section.rows} styles={styles} />)}
      {!record.summary ? <Text style={styles.hint}>旧记录未采集摘要，第二层仍可查看原有记录。</Text> : null}
      {record.summary?.scope === 'non_chat' ? <Text style={styles.hint}>非对话请求（对话专用摘要字段不适用）。</Text> : null}
      <View style={styles.summarySection}>
        <TouchableOpacity accessibilityRole="button" accessibilityState={{ expanded: rawExpanded }}
          accessibilityLabel={`原始请求与响应，${rawExpanded ? '收起' : '展开'}`}
          style={styles.bodyHeader} onPress={toggleRaw}>
          <Text style={styles.text}>原始请求与响应（第二层）</Text>
          <Text style={styles.hint}>{rawExpanded ? '收起' : '展开'}</Text>
          {rawExpanded
            ? <ChevronDown size={20} color={theme.colors.text.secondary} />
            : <ChevronRight size={20} color={theme.colors.text.secondary} />}
        </TouchableOpacity>
        {rawExpanded ? <View style={styles.rawActions}>
          <Text selectable style={styles.text}>{record.error === null ? '原始错误：无' : `原始错误：${record.error}`}</Text>
          <HttpBodySection title="请求正文（原文）" body={record.requestBody} styles={styles} />
          <HttpBodySection title="响应正文（原文）" body={record.responseBody} styles={styles} />
          <View style={styles.actions}>
            <Button title="复制请求正文" variant="secondary" onPress={() => copyRaw('请求正文', record.requestBody)} />
            <Button title="复制响应正文" variant="secondary" onPress={() => copyRaw('响应正文', record.responseBody)} />
          </View>
        </View> : null}
      </View>
    </ScrollView>
    <View style={styles.detailActions}>
      {copied ? <Text style={styles.hint}>已复制{copied}</Text> : null}
      {copyError ? <Text selectable accessibilityRole="alert" style={styles.error}>{copyError}</Text> : null}
      <Button title="复制安全摘要" variant="secondary" onPress={copySummary} />
    </View>
  </>;
}

export function AIRequestDiagnosticsScreen({ onBack }: { onBack(): void }) {
  const theme = useTheme();
  const styles = useMemo(() => createHttpDiagnosticsStyles(theme), [theme]);
  const [snapshot, setSnapshot] = useState<DiagnosticsSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<AIHttpExchange | null>(null);
  const [detailVisible, setDetailVisible] = useState(false);
  const refreshVersion = useRef(0);
  // 点按即转一圈：本地快照读取通常瞬间返回，用 loading 驱动循环动画反而看不见。
  const refreshSpin = useRef(new Animated.Value(0)).current;
  const refreshRotate = useMemo(
    () => refreshSpin.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] }),
    [refreshSpin],
  );

  // 记录变化触发的自动刷新不进入加载态，避免图标和开关跟着闪；只有首次和手动刷新才显示读取中。
  const refresh = useCallback(async (showLoading = true) => {
    const version = ++refreshVersion.current;
    if (showLoading) setLoading(true);
    try {
      const next = await aiHttpDiagnostics.getSnapshot();
      if (version !== refreshVersion.current) return;
      setSnapshot(next);
      setError(null);
    } catch (cause) {
      if (version === refreshVersion.current) setError(`读取失败：${describeError(cause)}`);
    } finally {
      // 收尾不区分来源：落后的那次请求被新请求取代时不能清标志，最新一次必须清，否则会卡在读取中。
      if (version === refreshVersion.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const unsubscribe = aiHttpDiagnostics.subscribe(() => { void refresh(false); });
    void refresh();
    return () => {
      unsubscribe();
      refreshVersion.current += 1;
    };
  }, [refresh]);

  const refreshFromButton = () => {
    refreshSpin.setValue(0);
    Animated.timing(refreshSpin, {
      toValue: 1, duration: 600, easing: Easing.linear, useNativeDriver: true,
    }).start();
    void refresh();
  };

  const run = async (operation: () => Promise<void>, failure: string) => {
    setBusy(true);
    setError(null);
    try {
      // 平台操作无论成败都会发出通知，快照由订阅统一刷新。
      await operation();
    } catch (cause) {
      setError(`${failure}：${describeError(cause)}`);
    } finally {
      setBusy(false);
    }
  };

  const setRecording = (enabled: boolean) => {
    const save = () => run(() => aiHttpDiagnostics.setEnabled(enabled), '保存记录开关失败');
    if (!enabled) { void save(); return; }
    showAppDialog({
      title: '开启 HTTP 记录',
      message: `${DIAGNOSTICS_COPY.content}\n${DIAGNOSTICS_COPY.activation}\n${DIAGNOSTICS_COPY.retention}\n${DIAGNOSTICS_COPY.sharing}`,
      buttons: [
        { text: '取消', style: 'cancel' },
        { text: '开启记录', onPress: save },
      ],
    });
  };

  const clear = () => showAppDialog({
    title: '清空 HTTP 记录',
    message: '删除本机保存的全部 HTTP 诊断记录，记录开关保持当前状态。',
    buttons: [
      { text: '取消', style: 'cancel' },
      { text: '清空', style: 'destructive', onPress: () => run(() => aiHttpDiagnostics.clear(), '清空记录失败') },
    ],
  });

  const displayedDetail = detail ? (snapshot?.records.find(item => item.id === detail.id) ?? detail) : null;

  return <SafeAreaView style={styles.screen} edges={['top', 'left', 'right', 'bottom']}>
    <NavigationHeader title="AI 请求诊断" onGoBack={onBack} help={{ sections: HELP_SECTIONS }} />
    <TextSelectionScrollView style={styles.scroll} contentContainerStyle={styles.content}>
      {snapshot ? <ThemedSurface variant="card" style={styles.card}>
        <ToggleField label="记录后续 AI HTTP 请求" style={styles.row} value={snapshot.enabled}
          disabled={busy} onValueChange={setRecording} />
      </ThemedSurface> : null}
      {error ? <Text selectable accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
      {snapshot?.error ? <Text selectable accessibilityRole="alert" style={styles.error}>诊断存储错误：{snapshot.error}</Text> : null}
      <View style={styles.listHeader}>
        <View style={styles.listTitle}>
          <Text style={styles.heading}>最近记录</Text>
          {snapshot ? <Text style={styles.hint}>{snapshot.records.length} / 10</Text> : null}
        </View>
        <TouchableOpacity accessibilityRole="button" accessibilityLabel="刷新记录" activeOpacity={0.6}
          disabled={busy || loading} style={styles.refresh} onPress={refreshFromButton}>
          <Animated.View style={{ transform: [{ rotate: refreshRotate }] }}>
            <RefreshCw size={18} color={loading ? theme.colors.text.tertiary : theme.colors.text.secondary} />
          </Animated.View>
        </TouchableOpacity>
      </View>
      {snapshot?.records.length === 0 ? <EmptyState title="暂无记录"
        description={snapshot.enabled ? '现在发起一次 AI 请求，完成后会显示在这里。' : '开启记录后发起一次 AI 请求，再回来查看。'} /> : null}
      {snapshot && snapshot.records.length > 0 ? <ThemedSurface variant="card" style={styles.card}>
        {snapshot.records.map((record, index) => <ListItem key={record.id}
          onPress={() => { setDetail(record); setDetailVisible(true); }}
          titleContent={<View style={styles.recordMain}>
            <Text style={styles.recordTitle} numberOfLines={1}>{record.model} · {record.transport === 'stream' ? '流式' : '非流式'}</Text>
            <Text style={styles.recordMeta}>{formatTime(record.startedAt)} · {describeStatus(record)}{' · '}
              {describeRecordOutcome(record)}</Text>
            <Text style={styles.recordMeta} numberOfLines={1}>{record.method} {formatHostPath(record.url)}</Text>
          </View>}
          rightContent={<ChevronRight size={18} color={theme.colors.text.tertiary} />}
          style={index === snapshot.records.length - 1 ? styles.lastItem : undefined} />)}
      </ThemedSurface> : null}
      {snapshot ? <Button title="清空记录" variant="text" style={styles.clear}
        textStyle={styles.clearText} disabled={busy || loading} onPress={clear} /> : null}
    </TextSelectionScrollView>
    {/* detail 在关闭动画期间保留，避免弹窗内容先变空；打开期间按 id 跟随最新快照，协议拒收回填无需重开即一致。 */}
    {displayedDetail ? <ModalSheet visible={detailVisible} title="记录详情" onClose={() => setDetailVisible(false)}>
      <ExchangeDetail key={displayedDetail.id} record={displayedDetail} active={detailVisible} styles={styles} />
    </ModalSheet> : null}
  </SafeAreaView>;
}
