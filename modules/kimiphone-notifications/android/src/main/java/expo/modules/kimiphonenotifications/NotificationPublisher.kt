package expo.modules.kimiphonenotifications

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import java.io.File
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.locks.ReentrantReadWriteLock
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlin.math.absoluteValue
import expo.modules.callringtone.CallRingtonePlayback
import expo.modules.androidoverlayruntime.OverlayPermissionGateway

internal object NotificationPublisher {
  // 子通知/摘要 displayId 前缀：与 TS 侧 Notification.ts 的拼接规则保持一致，撤销时按同规则还原。
  private const val CHILD_DISPLAY_ID_PREFIX = "kimiphone-msg-"
  private const val SUMMARY_DISPLAY_ID_PREFIX = "kimiphone-sum-"
  /** 来电发布诊断的固定 scope：getNotificationDiagnostics('incoming-call') 读取。 */
  private const val INCOMING_CALL_DIAGNOSTICS_SCOPE = "incoming-call"
  const val TOGETHER_LISTENING_DISPLAY_ID = "together-listening-live"
  private const val MAX_BODY_LENGTH = 120
  private val conversationPostMutexes = ConcurrentHashMap<String, Mutex>()
  private val conversationOperationLocks = ConcurrentHashMap<String, Any>()
  private val conversationOperationGate = ReentrantReadWriteLock(true)
  private val conversationStateLock = Any()

  fun permissionStatus(context: Context): Map<String, Any?> {
    // 诊断只读系统事实；创建 channel 由发布准入负责，不能在每次前台对账时修改系统通知。
    return mapOf(
      "postNotificationsGranted" to hasPostNotificationsPermission(context),
      "notificationsEnabled" to NotificationManagerCompat.from(context).areNotificationsEnabled(),
      "messageChannelImportance" to NotificationChannelRegistry.importance(
        context,
        NotificationChannelRegistry.MESSAGE_CHANNEL_ID,
      ),
      "incomingCallChannelImportance" to NotificationChannelRegistry.importance(
        context,
        NotificationChannelRegistry.INCOMING_CALL_CHANNEL_ID,
      ),
      // 实际 Channel 的锁屏可见性：OEM 可能在系统页单独关闭锁屏/悬浮通知，排障必须能看到真实值。
      "incomingCallChannelLockscreenVisibility" to NotificationChannelRegistry.lockscreenVisibility(
        context,
        NotificationChannelRegistry.INCOMING_CALL_CHANNEL_ID,
      ),
      "incomingCallBannerEnabled" to (NotificationChannelRegistry.importance(
        context, NotificationChannelRegistry.INCOMING_CALL_BANNER_CHANNEL_ID,
      ) >= NotificationManager.IMPORTANCE_HIGH),
    )
  }

  suspend fun postConversation(
    context: Context,
    payload: Map<String, Any?>,
  ): Map<String, Any?> {
    val aiId = payload.requiredString("aiId")
    val aiName = payload.requiredString("aiName")
    val message = payload.requiredString("message").truncateBody()
    val displayId = payload.requiredString("displayId")
    val scopeKey = payload.optionalString("scopeKey")
    val sessionId = payload.optionalString("sessionId")
    // 聚合维度：群聊 conversationKey = `group:<groupId>`，单聊缺省 `ai:<aiId>`。
    val conversationKey = payload.optionalString("conversationKey") ?: "ai:$aiId"
    val conversationKind = payload.optionalString("conversationKind")
    val groupId = payload.optionalString("groupId")
    val conversationTitle = payload.optionalString("conversationTitle") ?: aiName
    val senderName = payload.optionalString("senderName") ?: aiName
    val senderAvatar = payload.optionalString("senderAvatar")
    // eventId 逐段唯一（TS 侧 logicalMessageId:segmentIndex），同 eventId 重发幂等更新同一条子通知。
    val eventId = payload.optionalString("eventId") ?: displayId
    val result = preflight(
      context = context,
      channelId = NotificationChannelRegistry.MESSAGE_CHANNEL_ID,
      displayId = displayId,
    )
    if (result != null) {
      NotificationStateStore.recordDiagnostics(
        context,
        scopeKey,
        aiId,
        sessionId,
        false,
        result["status"] as String,
      )
      return result
    }

    val conversationMutex = conversationPostMutexes.computeIfAbsent(conversationKey) { Mutex() }
    return conversationMutex.withLock {
      conversationOperationGate.readLock().lock()
      try {
        return@withLock MessageArrivalProgress.publishTurn(payload.optionalString("turnRunId"),
          postResult("cancelled", false, displayId, "turn_display_interrupted")) {
          synchronized(conversationOperationLock(conversationKey)) {
          val (legacyDisplayIds, upsert) = synchronized(conversationStateLock) {
            // 升级前展示的合并形态通知（全应用汇总 + 每会话合并）一次性清理，避免新旧并存。
            val legacyDisplayIds = NotificationStateStore.consumeLegacyMergedNotificationCleanup(context).orEmpty()
            val now = System.currentTimeMillis()
            val upsert = NotificationStateStore.upsertConversation(
              context = context,
              conversationKey = conversationKey,
              conversationTitle = conversationTitle,
              conversationKind = conversationKind,
              groupId = groupId,
              aiId = aiId,
              senderName = senderName,
              senderAvatar = senderAvatar,
              sessionId = sessionId,
              deliveryKind = payload.optionalString("deliveryKind") ?: "passive",
              triggerSource = payload.optionalString("triggerSource"),
              relatedEntityId = payload.optionalString("relatedEntityId"),
              childId = eventId,
              message = message,
              lastMessageAt = now,
              committedMessageId = (payload["committedMessageId"] as? Number)?.toLong(),
            )
            legacyDisplayIds to upsert
          }
          val state = upsert.state
          val manager = NotificationManagerCompat.from(context)
          // 这些 cancel 不读改写 SharedPreferences，可在全局状态锁外执行。
          legacyDisplayIds.forEach { legacyId ->
            manager.cancel(legacyId.toNotificationId())
          }
          // 超出上限的最旧子通知同步下线。
          upsert.evictedChildIds.forEach { evictedChildId ->
            manager.cancel(childDisplayId(conversationKey, evictedChildId).toNotificationId())
          }

          // 构建通知可能读取头像文件，不把文件 IO 放进全局状态锁。
          val childAvatar = loadBitmap(context, payload.optionalString("aiAvatar") ?: state.senderAvatar)
          val summaryAvatar = loadBitmap(context, state.senderAvatar)
          // 每段消息一条独立子通知：独立 ID、各自响铃；群聊标题用发送者名，单聊用 AI 名。
          val childResponseData = conversationResponseData(
            payload,
            displayId,
            state.lastMessageAt,
            "ai-message",
          ) + mapOf("childId" to eventId)
          val notification = NotificationCompat.Builder(
            context,
            NotificationChannelRegistry.MESSAGE_CHANNEL_ID,
          )
            .setSmallIcon(resolveSmallIcon(context))
            .setContentTitle(if (conversationKind == "group") senderName else state.conversationTitle)
            .setContentText(message)
            .setLargeIcon(childAvatar)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setGroup(conversationKey)
            .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_ALL)
            // 同一 eventId 重投只更新；不同 eventId 是新 child，仍会各自提醒。
            .setOnlyAlertOnce(true)
            .setAutoCancel(true)
            .setWhen(state.lastMessageAt)
            .setShowWhen(true)
            .setContentIntent(
              buildOpenActivityIntent(
                context = context,
                displayId = displayId,
                data = childResponseData,
              ),
            )
            .setDeleteIntent(
              buildResponseIntent(
                context = context,
                displayId = displayId,
                action = "dismiss",
                data = childResponseData,
              ),
            )
            .build()

          manager.notify(displayId.toNotificationId(), notification)
          updateConversationSummary(context, conversationKey, state, summaryAvatar)
          NotificationStateStore.recordDiagnostics(context, scopeKey, aiId, sessionId, true, null)
          postResult("posted", true, displayId, null)
          }
        }
      } catch (error: RuntimeException) {
        val errorMessage = error.message ?: error.javaClass.simpleName
        NotificationStateStore.recordDiagnostics(context, scopeKey, aiId, sessionId, false, errorMessage)
        postResult("failed", false, displayId, errorMessage)
      } finally {
        conversationOperationGate.readLock().unlock()
      }
    }
  }

  fun postIncomingCall(context: Context, payload: Map<String, Any?>, foreground: Boolean): Map<String, Any?> {
    val ringDurationMs = (payload["ringDurationMs"] as? Number)?.toLong()
      ?: throw IllegalArgumentException("来电响铃时长不能为空")
    val displayId = payload.requiredString("displayId")
    val callId = payload.requiredString("callId")
    val aiId = payload.requiredString("aiId")
    val aiName = payload.requiredString("aiName")
    val sessionId = payload.requiredString("sessionId")
    val body = payload.requiredString("body").truncateBody()
    val preferencesId = NotificationChannelRegistry.INCOMING_CALL_CHANNEL_ID
    val channelId = if (foreground) preferencesId else NotificationChannelRegistry.INCOMING_CALL_BANNER_CHANNEL_ID
    val rejected = preflight(context, preferencesId, displayId)
    val manager = context.getSystemService(NotificationManager::class.java)
    val preferences = manager.getNotificationChannel(preferencesId)
    val channel = manager.getNotificationChannel(channelId)
    val canOpenFromBackground = !foreground && OverlayPermissionGateway.isGranted(context)

    fun record(posted: Boolean, error: String?) = NotificationStateStore.recordDiagnostics(
      context, INCOMING_CALL_DIAGNOSTICS_SCOPE, aiId, sessionId, posted, error,
      incomingCallChannelImportance = preferences.importance,
      incomingCallChannelLockscreenVisibility = preferences.lockscreenVisibility,
      notificationsEnabled = manager.areNotificationsEnabled(),
    )

    if (rejected != null) {
      record(false, rejected["error"] as String?)
      return rejected
    }
    if (!foreground && channel.importance < NotificationManager.IMPORTANCE_HIGH) {
      val displayError = "系统来电横幅已关闭，请检查来电横幅通知设置"
      record(false, displayError)
      return postResult("banner_disabled", false, displayId, displayError)
    }

    val now = System.currentTimeMillis()
    val data = mapOf(
      "type" to "ai-incoming-call",
      "aiId" to aiId,
      "aiName" to aiName,
      "sessionId" to sessionId,
      "callId" to callId,
      "notificationId" to displayId,
      "lastMessageAt" to now,
    )

    return try {
      val open = buildOpenActivityIntent(context, displayId, data)
      val builder = NotificationCompat.Builder(context, channelId)
        .setSmallIcon(resolveSmallIcon(context))
        .setContentTitle("$aiName 来电")
        .setContentText(body)
        .setStyle(NotificationCompat.BigTextStyle().bigText(body))
        .setLargeIcon(loadBitmap(context, payload.optionalString("aiAvatar")))
        .setCategory(NotificationCompat.CATEGORY_CALL)
        .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
        .setOngoing(true)
        .setTimeoutAfter(ringDurationMs)
        .setWhen(now)
        .setContentIntent(open)
        .addAction(0, "打开来电", open)
        .addAction(0, "拒接", buildResponseIntent(context, displayId, "reject", data))
      if (foreground) builder.setSilent(true)

      // AndroidX 的 setSilent 也抑制横幅。后台用独立的高重要性展示通道，
      // 留出原有通道的铃振设置和每角色循环铃声；系统若已负责某项提醒，原生播放器让出该项。
      val alertsBySystem = channel.takeUnless { foreground }
      startIncomingCallAlert(context, callId, payload.optionalString("ringtoneUri"), ringDurationMs, preferences, alertsBySystem)
      manager.notify(displayId.toNotificationId(), builder.build())
      var failureMessage: String? = null
      if (foreground) {
        NotificationResponseDispatcher.recordForApp(context, data + ("notificationAction" to "open"))
      } else if (canOpenFromBackground) {
        try {
          // 系统可静默拦截后台启动。通知独立发布，只有这条来电的 RN 页面才执行接听。
          context.startActivity(openActivityIntent(context, displayId, data))
        } catch (failure: RuntimeException) {
          failureMessage = "无法自动打开来电页：${failure.message ?: failure.javaClass.simpleName}"
        }
      }
      record(true, failureMessage)
      postResult("posted", true, displayId, failureMessage)
    } catch (failure: RuntimeException) {
      dismissIncomingCall(context, callId)
      val error = failure.message ?: failure.javaClass.simpleName
      record(false, error)
      postResult("failed", false, displayId, error)
    }
  }

  private fun startIncomingCallAlert(
    context: Context,
    callId: String,
    uri: String?,
    durationMs: Long,
    preferences: NotificationChannel,
    alertsBySystem: NotificationChannel?,
  ) {
    val vibrationPattern = if (preferences.shouldVibrate() && alertsBySystem?.shouldVibrate() != true) {
      preferences.vibrationPattern ?: NotificationChannelRegistry.vibrationPattern
    } else null
    val soundEnabled = preferences.importance >= NotificationManager.IMPORTANCE_DEFAULT &&
      preferences.sound != null && alertsBySystem?.sound == null
    CallRingtonePlayback.start(context, callId, uri, "incoming", durationMs = durationMs,
      vibrationPattern = vibrationPattern, soundEnabled = soundEnabled)
  }

  fun upsertTogetherListening(
    context: Context,
    payload: Map<String, Any?>,
  ): Map<String, Any?> {
    val activityId = payload.requiredString("activityId")
    val hostAiId = payload.requiredString("hostAiId")
    val chatSessionId = payload.requiredString("chatSessionId")
    val activatedAtEpochMs = (payload["activatedAtEpochMs"] as? Number)?.toLong()
      ?: throw IllegalArgumentException("通知字段 activatedAtEpochMs 不能为空")
    val aiName = payload.requiredString("aiName")
    val manager = NotificationManagerCompat.from(context)
    NotificationChannelRegistry.ensureChannels(context)
    val channelImportance = NotificationChannelRegistry.importance(
      context,
      NotificationChannelRegistry.TOGETHER_LISTENING_CHANNEL_ID,
    )
    if (NotificationStateStore.isTogetherListeningDismissed(context, activityId)) {
      return togetherListeningResult(
        status = "suppressed",
        posted = false,
        dismissedForCurrentActivity = true,
        channelImportance = channelImportance,
        error = null,
      )
    }

    val preflight = preflight(
      context,
      NotificationChannelRegistry.TOGETHER_LISTENING_CHANNEL_ID,
      TOGETHER_LISTENING_DISPLAY_ID,
    )
    if (preflight != null) {
      return togetherListeningResult(
        status = preflight["status"] as String,
        posted = false,
        dismissedForCurrentActivity = false,
        channelImportance = channelImportance,
        error = preflight["error"] as String?,
      )
    }

    val responseData = mapOf(
      "type" to "together-listening",
      "activityId" to activityId,
      "hostAiId" to hostAiId,
      "aiId" to hostAiId,
      "chatSessionId" to chatSessionId,
      "sessionId" to chatSessionId,
      "notificationId" to TOGETHER_LISTENING_DISPLAY_ID,
    )
    return try {
      val leaveIntent = buildResponseIntent(
        context,
        TOGETHER_LISTENING_DISPLAY_ID,
        "leave",
        responseData,
      )
      val content = "与 $aiName 一起听网易云音乐"
      val builder = NotificationCompat.Builder(
        context,
        NotificationChannelRegistry.TOGETHER_LISTENING_CHANNEL_ID,
      )
        .setSmallIcon(expo.modules.kimiphonenotifications.R.drawable.ic_together_listening)
        .setContentTitle("正在一起听")
        .setContentText(content)
        .setStyle(NotificationCompat.BigTextStyle().bigText(content))
        .setLargeIcon(loadBitmap(context, payload.optionalString("aiAvatar")))
        .setCategory(NotificationCompat.CATEGORY_SERVICE)
        .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
        .setPriority(NotificationCompat.PRIORITY_LOW)
        .setOnlyAlertOnce(true)
        .setSilent(true)
        .setAutoCancel(false)
        .setOngoing(true)
        .setWhen(activatedAtEpochMs)
        .setShowWhen(true)
        .setUsesChronometer(true)
        .setContentIntent(
          buildOpenActivityIntent(
            context,
            TOGETHER_LISTENING_DISPLAY_ID,
            responseData,
          ),
        )
        .setDeleteIntent(
          buildResponseIntent(context, TOGETHER_LISTENING_DISPLAY_ID, "dismiss", responseData),
        )
        .addAction(
          NotificationCompat.Action.Builder(
            expo.modules.kimiphonenotifications.R.drawable.ic_together_listening,
            "退出一起听",
            leaveIntent,
          ).build(),
        )
      val notification = builder.build()
      manager.notify(TOGETHER_LISTENING_DISPLAY_ID.toNotificationId(), notification)
      NotificationStateStore.setTogetherListeningCurrentActivity(context, activityId)
      togetherListeningResult(
        status = "posted",
        posted = true,
        dismissedForCurrentActivity = false,
        channelImportance = channelImportance,
        error = null,
      )
    } catch (error: RuntimeException) {
      togetherListeningResult(
        status = "failed",
        posted = false,
        dismissedForCurrentActivity = false,
        channelImportance = channelImportance,
        error = error.message ?: error.javaClass.simpleName,
      )
    }
  }

  fun dismissTogetherListening(context: Context, activityId: String?) {
    val currentActivityId = NotificationStateStore.readTogetherListeningCurrentActivity(context)
    if (activityId != null && currentActivityId != null && currentActivityId != activityId) {
      return
    }
    NotificationManagerCompat.from(context)
      .cancel(TOGETHER_LISTENING_DISPLAY_ID.toNotificationId())
    NotificationStateStore.clearTogetherListeningCurrentActivity(context)
  }

  /** 按会话聚合 key 撤销整组（全部子通知 + 会话摘要）：null 表示撤销全部会话通知。 */
  fun dismissConversation(context: Context, conversationKey: String?) {
    if (conversationKey.isNullOrBlank()) {
      conversationOperationGate.writeLock().lock()
      try {
        val states = synchronized(conversationStateLock) {
          val states = NotificationStateStore.readConversations(context)
          NotificationStateStore.clearConversations(context)
          states
        }
        val manager = NotificationManagerCompat.from(context)
        states.forEach { state ->
          cancelConversationNotifications(manager, state)
        }
      } finally {
        conversationOperationGate.writeLock().unlock()
      }
      return
    }

    withConversationOperationLock(conversationKey) {
      val manager = NotificationManagerCompat.from(context)
      val state = synchronized(conversationStateLock) {
        val current = NotificationStateStore.readConversation(context, conversationKey)
        // 状态缺失也要执行 remove，保持 SharedPreferences 读改写与发布互斥。
        NotificationStateStore.removeConversation(context, conversationKey)
        current
      }
      state?.let {
        cancelConversationNotifications(manager, it)
      }
      // 状态缺失也要兜底 cancel 摘要，避免残留空组。
      manager.cancel(summaryDisplayId(conversationKey).toNotificationId())
    }
  }

  /** 滑掉单条子通知：只移除该子通知并刷新摘要计数，不撤销整组。 */
  fun dismissChild(context: Context, conversationKey: String, childId: String) {
    withConversationOperationLock(conversationKey) {
      val manager = NotificationManagerCompat.from(context)
      manager.cancel(childDisplayId(conversationKey, childId).toNotificationId())
      val state = synchronized(conversationStateLock) {
        NotificationStateStore.removeChild(context, conversationKey, childId)
        NotificationStateStore.readConversation(context, conversationKey)
      }
      if (state == null) {
        manager.cancel(summaryDisplayId(conversationKey).toNotificationId())
      } else {
        updateConversationSummary(context, conversationKey, state)
      }
    }
  }

  fun dismissIncomingCall(context: Context, callId: String) {
    CallRingtonePlayback.stop(callId)
    NotificationManagerCompat.from(context).cancel(callDisplayId(callId).toNotificationId())
  }

  /** 阅读回执只撤销实际展示的消息，不能把同一 AI 的其他会话或屏外未读一起清掉。 */
  fun dismissReadMessages(context: Context, sessionId: String, messageIds: List<String>, clientMessageIds: List<String>) {
    val ids = messageIds.toSet()
    val clients = clientMessageIds.toSet()
    conversationOperationGate.writeLock().lock()
    try {
      val states = synchronized(conversationStateLock) { NotificationStateStore.readConversations(context) }
      for (state in states) {
        for (child in state.children) {
          if (child.sessionId == sessionId &&
            (child.committedMessageId?.toString() in ids || child.childId in clients)) {
            dismissChild(context, state.conversationKey, child.childId)
          }
        }
      }
    } finally {
      conversationOperationGate.writeLock().unlock()
    }
  }

  fun callDisplayId(callId: String) = "kimiphone-call-$callId"

  private fun childDisplayId(conversationKey: String, childId: String) =
    "$CHILD_DISPLAY_ID_PREFIX$conversationKey-$childId"

  private fun summaryDisplayId(conversationKey: String) =
    "$SUMMARY_DISPLAY_ID_PREFIX$conversationKey"

  private fun conversationOperationLock(conversationKey: String): Any =
    conversationOperationLocks.computeIfAbsent(conversationKey) { Any() }

  private fun <T> withConversationOperationLock(
    conversationKey: String,
    operation: () -> T,
  ): T {
    conversationOperationGate.readLock().lock()
    return try {
      synchronized(conversationOperationLock(conversationKey)) {
        operation()
      }
    } finally {
      conversationOperationGate.readLock().unlock()
    }
  }

  private fun cancelConversationNotifications(
    manager: NotificationManagerCompat,
    state: ConversationNotificationState,
  ) {
    state.children.forEach { child ->
      manager.cancel(childDisplayId(state.conversationKey, child.childId).toNotificationId())
    }
    manager.cancel(summaryDisplayId(state.conversationKey).toNotificationId())
  }

  /** 每会话一个组摘要：标题会话名、内容 N 条新消息、subText 最新一条预览；静默不抢子通知提醒。 */
  private fun updateConversationSummary(
    context: Context,
    conversationKey: String,
    state: ConversationNotificationState,
    senderAvatarBitmap: Bitmap? = null,
  ) {
    val manager = NotificationManagerCompat.from(context)
    if (state.children.isEmpty()) {
      manager.cancel(summaryDisplayId(conversationKey).toNotificationId())
      return
    }

    val displayId = summaryDisplayId(conversationKey)
    val latest = state.children.last()
    // 群聊摘要预览带发送者名前缀；单聊直接放内容。
    val latestPreview = if (state.conversationKind == "group" && !latest.senderName.isNullOrBlank()) {
      "${latest.senderName}: ${latest.text}"
    } else {
      latest.text
    }
    val responseData = mapOf(
      "type" to "ai-message-summary",
      "aiId" to state.aiId,
      "latestAiId" to state.aiId,
      "aiName" to state.conversationTitle,
      "sessionId" to state.sessionId,
      "conversationKey" to state.conversationKey,
      "conversationKind" to state.conversationKind,
      "groupId" to state.groupId,
      "notificationId" to displayId,
      "lastMessageAt" to state.lastMessageAt,
    )
    val summary = NotificationCompat.Builder(context, NotificationChannelRegistry.MESSAGE_CHANNEL_ID)
      .setSmallIcon(resolveSmallIcon(context))
      .setContentTitle(state.conversationTitle)
      .setContentText("${state.children.size} 条新消息")
      .setSubText(latestPreview)
      .setLargeIcon(senderAvatarBitmap ?: loadBitmap(context, state.senderAvatar))
      .setCategory(NotificationCompat.CATEGORY_MESSAGE)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setGroup(conversationKey)
      .setGroupSummary(true)
      .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN)
      .setOnlyAlertOnce(true)
      .setAutoCancel(true)
      .setWhen(state.lastMessageAt)
      .setShowWhen(true)
      .setContentIntent(buildOpenActivityIntent(context, displayId, responseData))
      .setDeleteIntent(buildResponseIntent(context, displayId, "dismiss", responseData))
      .build()
    manager.notify(displayId.toNotificationId(), summary)
  }

  private fun preflight(
    context: Context,
    channelId: String,
    displayId: String,
  ): Map<String, Any?>? {
    NotificationChannelRegistry.ensureChannels(context)
    if (!hasPostNotificationsPermission(context)) {
      return postResult("permission_denied", false, displayId, "post_notifications_permission_missing")
    }
    if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) {
      return postResult("notifications_disabled", false, displayId, "application_notifications_disabled")
    }
    if (NotificationChannelRegistry.importance(context, channelId) == NotificationManager.IMPORTANCE_NONE) {
      return postResult("channel_disabled", false, displayId, "notification_channel_disabled")
    }
    return null
  }

  private fun hasPostNotificationsPermission(context: Context): Boolean {
    return ContextCompat.checkSelfPermission(
      context,
      Manifest.permission.POST_NOTIFICATIONS,
    ) == PackageManager.PERMISSION_GRANTED
  }

  private fun buildResponseIntent(
    context: Context,
    displayId: String,
    action: String,
    data: Map<String, Any?>,
  ): PendingIntent {
    val intent = Intent(context, NotificationActionReceiver::class.java).apply {
      this.action = "${context.packageName}.NOTIFICATION_RESPONSE.$action.$displayId"
      putExtra("notificationAction", action)
      data.forEach { (key, value) ->
        when (value) {
          is String -> putExtra(key, value)
          is Long -> putExtra(key, value)
          is Int -> putExtra(key, value)
          is Boolean -> putExtra(key, value)
        }
      }
    }
    return PendingIntent.getBroadcast(
      context,
      "$displayId:$action".hashCode(),
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
  }

  /** 用户打开通知直接进入 Activity；广播只承接滑走、拒接和退出等无界面动作。 */
  private fun buildOpenActivityIntent(
    context: Context,
    displayId: String,
    data: Map<String, Any?>,
  ): PendingIntent = PendingIntent.getActivity(
    context, "$displayId:open".hashCode(), openActivityIntent(context, displayId, data),
    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
  )

  private fun openActivityIntent(context: Context, displayId: String, data: Map<String, Any?>): Intent {
    val incoming = data["type"] == "ai-incoming-call"
    val entry = if (incoming) IncomingCallOpenActivity::class.java else NotificationOpenActivity::class.java
    return Intent(context, entry).apply {
      action = "${context.packageName}.NOTIFICATION.open.$displayId"
      putExtra("notificationAction", "open")
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
      if (incoming) addFlags(Intent.FLAG_ACTIVITY_NO_ANIMATION)
      data.forEach { (key, value) ->
        when (value) {
          is String -> putExtra(key, value)
          is Long -> putExtra(key, value)
          is Int -> putExtra(key, value)
          is Boolean -> putExtra(key, value)
        }
      }
    }
  }

  private fun conversationResponseData(
    payload: Map<String, Any?>,
    displayId: String,
    timestamp: Long,
    type: String,
  ): Map<String, Any?> {
    val aiId = payload.requiredString("aiId")
    return mapOf(
      "type" to type,
      "aiId" to aiId,
      "aiName" to payload.requiredString("aiName"),
      "sessionId" to payload.optionalString("sessionId"),
      "deliveryKind" to (payload.optionalString("deliveryKind") ?: "passive"),
      "triggerSource" to payload.optionalString("triggerSource"),
      "relatedEntityId" to payload.optionalString("relatedEntityId"),
      "conversationKey" to (payload.optionalString("conversationKey") ?: "ai:$aiId"),
      "conversationKind" to payload.optionalString("conversationKind"),
      "groupId" to payload.optionalString("groupId"),
      "notificationId" to displayId,
      "lastMessageAt" to timestamp,
    )
  }

  private fun resolveSmallIcon(context: Context): Int {
    return context.applicationInfo.icon.takeIf { it != 0 }
      ?: android.R.drawable.stat_notify_chat
  }

  /** 通知头像会在同一发布批次的子通知和摘要间复用。 */
  private fun loadBitmap(context: Context, value: String?): Bitmap? {
    val source = value?.trim().orEmpty()
    if (source.isEmpty()) return null
    readAvatarCache(source)?.let { return it }
    val decoded = try {
      when {
        source.startsWith("content://") || source.startsWith("file://") ->
          context.contentResolver.openInputStream(Uri.parse(source))?.use(BitmapFactory::decodeStream)
        source.startsWith("/") -> BitmapFactory.decodeFile(source)
        Regex("^[a-zA-Z]:[\\\\/]").containsMatchIn(source) -> BitmapFactory.decodeFile(File(source).path)
        else -> null
      }
    } catch (_: RuntimeException) {
      null
    }
    if (decoded != null) writeAvatarCache(source, decoded)
    return decoded
  }

  // 单条目缓存复用最近一张只读通知头像。
  private var lastDecodedAvatar: Pair<String, Bitmap>? = null

  @Synchronized
  private fun readAvatarCache(source: String): Bitmap? =
    lastDecodedAvatar?.takeIf { it.first == source }?.second

  @Synchronized
  private fun writeAvatarCache(source: String, bitmap: Bitmap) {
    lastDecodedAvatar = source to bitmap
  }

  private fun postResult(
    status: String,
    posted: Boolean,
    displayId: String,
    error: String?,
  ): Map<String, Any?> = mapOf(
    "status" to status,
    "posted" to posted,
    "displayId" to displayId,
    "error" to error,
  )

  private fun togetherListeningResult(
    status: String,
    posted: Boolean,
    dismissedForCurrentActivity: Boolean,
    channelImportance: Int,
    error: String?,
  ): Map<String, Any?> = mapOf(
    "status" to status,
    "posted" to posted,
    "displayId" to TOGETHER_LISTENING_DISPLAY_ID,
    "dismissedForCurrentActivity" to dismissedForCurrentActivity,
    "channelImportance" to channelImportance,
    "error" to error,
    "lastProjectionError" to error,
  )

  private fun String.toNotificationId(): Int = hashCode().absoluteValue

  private fun String.truncateBody(): String {
    return if (length <= MAX_BODY_LENGTH) this else take(MAX_BODY_LENGTH - 3) + "..."
  }

  private fun Map<String, Any?>.requiredString(key: String): String {
    return (this[key] as? String)?.trim().orEmpty().ifEmpty {
      throw IllegalArgumentException("通知字段 $key 不能为空")
    }
  }

  private fun Map<String, Any?>.optionalString(key: String): String? {
    return (this[key] as? String)?.trim()?.ifEmpty { null }
  }
}
