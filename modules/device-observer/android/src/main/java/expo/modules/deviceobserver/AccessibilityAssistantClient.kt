package expo.modules.deviceobserver

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.content.pm.PackageManager
import android.os.Binder
import android.os.Bundle
import android.os.IBinder
import android.os.ParcelFileDescriptor
import android.provider.Settings
import com.skylucky.kimiphone.accessibility.contract.AssistantBundles
import com.skylucky.kimiphone.accessibility.contract.AssistantContract
import com.skylucky.kimiphone.accessibility.contract.AssistantWindowFact
import com.skylucky.kimiphone.accessibility.contract.IAccessibilityAssistant
import com.skylucky.kimiphone.accessibility.contract.IScreenshotCallback
import com.skylucky.kimiphone.accessibility.contract.ISemanticSnapshotCallback
import com.skylucky.kimiphone.accessibility.contract.IWindowFactCallback
import com.skylucky.kimiphone.accessibility.contract.IXiaohongshuStepCallback
import com.skylucky.kimiphone.accessibility.core.window.DeviceWindowIdentity
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull

/**
 * 主应用侧无障碍助手 IPC 客户端：绑定、版本握手、事实订阅与一次性调用的唯一所有者。
 *
 * 不变量：
 * - 所有连接状态迁移与请求派发都在单线程 executor 上串行发生；
 * - generation 在每次断连时递增，任何旧连接迟到的结果（窗口事件、一次性回调）
 *   都因 generation 不匹配被丢弃，不会覆盖新连接的事实；
 * - 断连即结束全部在途请求并释放订阅；重连只恢复绑定、握手与窗口事实订阅，
 *   新连接先拿到握手与首帧快照，再向消费者报告可用；
 * - 主线程从不做阻塞式跨进程调用。
 */
class AccessibilityAssistantClient private constructor(
  context: Context,
) {
  private val appContext = context.applicationContext
  private val helperPackage = AssistantContract.helperPackageForClient(appContext.packageName)
  private val executor = Executors.newSingleThreadScheduledExecutor { runnable ->
    Thread(runnable, "assistant-ipc").apply { isDaemon = true }
  }

  /** 一次性调用在绑定完成前排队；断连时整批以断开错误结束。 */
  private data class PendingServiceRequest(
    val requireCompatible: Boolean,
    val deliver: (IAccessibilityAssistant?, Exception?) -> Unit,
  )

  private var service: IAccessibilityAssistant? = null
  private var connection: ServiceConnection? = null
  private var generation = 0L
  @Volatile private var handshake: AssistantBundles.Handshake? = null
  private var wantWindowFacts = false
  private var windowCallback: IWindowFactCallback.Stub? = null
  private var processToken: Binder? = null
  @Volatile private var lastFact: AssistantWindowFact? = null
  private var lastFactRevision = -1L
  @Volatile private var assistantConnected = false
  private var remoteReservation: String? = null
  private val pending = ArrayDeque<PendingServiceRequest>()

  /** 在途一次性调用；断连或 Provider 切换时按各自语义收尾，不悬挂等回执。 */
  private inner class ActiveCall(val fail: () -> Unit)

  private val activeCalls = HashSet<ActiveCall>()

  // ---- 安装 / 签名 / 授权状态（设置页与能力准入共用，不需要绑定） ----

  /** 助手安装与签名事实；签名不匹配时禁止发起绑定。 */
  fun installationStatus(): AccessibilityAssistantInstallation {
    val manager = appContext.packageManager
    val info = try {
      manager.getPackageInfo(
        helperPackage,
        PackageManager.PackageInfoFlags.of(0L),
      )
    } catch (error: PackageManager.NameNotFoundException) {
      return AccessibilityAssistantInstallation(
        helperPackageName = helperPackage,
        installed = false,
        signatureMatch = false,
        versionName = null,
        versionCode = null,
      )
    }
    val signatureMatch = manager.checkSignatures(
      appContext.packageName,
      helperPackage,
    ) == PackageManager.SIGNATURE_MATCH
    return AccessibilityAssistantInstallation(
      helperPackageName = helperPackage,
      installed = true,
      signatureMatch = signatureMatch,
      versionName = info.versionName,
      versionCode = info.longVersionCode,
    )
  }

  /**
   * 系统无障碍开关事实。直接读 enabled_accessibility_services：
   * Android 13 的 getEnabledAccessibilityServiceList 取自系统已绑定服务集合，
   * 无法区分「开关打开」与「服务连上」，只有这份字符串代表用户授权。
   * 内置服务与助手组件共用同一读取逻辑。
   */
  private fun isAccessibilityComponentEnabled(component: ComponentName): Boolean {
    val enabled = Settings.Secure.getString(
      appContext.contentResolver,
      Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES,
    ) ?: return false
    val longName = component.flattenToString()
    val shortName = component.flattenToShortString()
    return enabled.split(':').any { it == longName || it == shortName }
  }

  fun isBuiltinAuthorized(): Boolean =
    isAccessibilityComponentEnabled(ComponentName(appContext, DeviceObserverAccessibilityService::class.java))

  /** 助手组件的系统授权事实。 */
  fun isAssistantAuthorized(): Boolean {
    return isAccessibilityComponentEnabled(
      ComponentName(helperPackage, AssistantContract.ACCESSIBILITY_SERVICE_CLASS),
    )
  }

  /** 最近一次握手/事件确认的助手无障碍服务连接事实。 */
  fun isAssistantConnected(): Boolean = assistantConnected

  /** 当前会话的握手事实；尚未握手或已断连时为 null。 */
  fun currentHandshake(): AssistantBundles.Handshake? = handshake

  // ---- 窗口事实订阅（软锁与设置页共用；无 RN 页面时也要工作） ----

  /** 声明需要窗口事实流；幂等。订阅随进程存活，断连自动重连恢复。 */
  fun ensureWindowFactsSubscription() {
    executor.execute {
      wantWindowFacts = true
      if (service != null && handshake?.contractVersion == AssistantContract.VERSION) {
        if (windowCallback == null) subscribeWindowFactsLocked()
      } else {
        ensureBoundLocked()
      }
    }
  }

  /**
   * 设置页的状态探测：只建立绑定与握手（拿到助手版本与授权事实），
   * 不订阅窗口事实——Provider 未选中助手时事实流保持静默。
   */
  suspend fun probe(): AssistantBundles.Handshake? = try {
    withTimeoutOrNull(BIND_TIMEOUT_MS) {
      val bound = awaitServiceInternal(requireCompatible = false)
      onBoundService(bound) {
        AssistantBundles.bundleToHandshake(it.handshake(AssistantContract.VERSION, appContext.packageName))
      }
    }
  } catch (error: AccessibilityAssistantException) {
    null
  }

  // ---- 一次性调用 ----

  /** 读取冻结语义快照；错误 reason 与进程内时代完全一致。 */
  suspend fun readSemanticSnapshot(expected: DeviceWindowIdentity): Map<String, Any?> {
    val bound = awaitService()
    return suspendCancellableCoroutine { continuation ->
      executor.execute {
        val call = ActiveCall {
          if (continuation.isActive) {
            continuation.resumeWithException(
              DeviceSemanticReadException(
                "accessibility_disconnected",
                "无障碍助手连接已断开，语义读取已取消",
              ),
            )
          }
        }
        if (!continuation.isActive || !assistantConnected || bound.generation != generation) {
          call.fail()
          return@execute
        }
        activeCalls.add(call)
        continuation.invokeOnCancellation { executor.execute { activeCalls.remove(call) } }
        val callback = object : ISemanticSnapshotCallback.Stub() {
          override fun onSemanticSnapshotResult(result: Bundle) {
            executor.execute {
              activeCalls.remove(call)
              if (bound.generation != generation || !continuation.isActive) {
                return@execute
              }
              deliverResult(result, AssistantBundles.KEY_SNAPSHOT, continuation) { code, message ->
                DeviceSemanticReadException(code, message)
              }
            }
          }
        }
        try {
          bound.service.readSemanticSnapshot(
            AssistantBundles.expectedWindowToBundle(expected.packageName, expected.windowId),
            callback,
          )
        } catch (error: Exception) {
          activeCalls.remove(call)
          continuation.resumeWithException(transportFailure("semantic_read_failed", error))
        }
      }
    }
  }

  /**
   * 截图并写入调用方提供的私有文件描述符。本方法只负责跨进程调用：
   * 文件创建、收尾改名与失败清理由 AccessibilityScreenshotWriter 负责。
   * 本地描述符由写入器统一关闭，助手持有自己那份。
   */
  suspend fun captureScreenshot(
    target: String,
    expected: DeviceWindowIdentity?,
    output: ParcelFileDescriptor,
  ): Map<String, Any?> {
    val bound = awaitService()
    return suspendCancellableCoroutine { continuation ->
      executor.execute {
        val call = ActiveCall {
          if (continuation.isActive) {
            continuation.resumeWithException(
              DeviceScreenshotException(
                "accessibility_disconnected",
                "无障碍助手连接已断开，截屏已取消",
              ),
            )
          }
        }
        if (!continuation.isActive || !assistantConnected || bound.generation != generation) {
          call.fail()
          return@execute
        }
        activeCalls.add(call)
        continuation.invokeOnCancellation { executor.execute { activeCalls.remove(call) } }
        val callback = object : IScreenshotCallback.Stub() {
          override fun onScreenshotResult(result: Bundle) {
            executor.execute {
              activeCalls.remove(call)
              if (bound.generation != generation || !continuation.isActive) {
                return@execute
              }
              deliverResult(result, AssistantBundles.KEY_SCREENSHOT, continuation) { code, message ->
                DeviceScreenshotException(code, message)
              }
            }
          }
        }
        try {
          val expectedBundle = expected?.let {
            AssistantBundles.expectedWindowToBundle(it.packageName, it.windowId)
          }
          bound.service.captureScreenshot(
            AssistantBundles.screenshotRequestBundle(target, expectedBundle),
            output,
            callback,
          )
        } catch (error: Exception) {
          activeCalls.remove(call)
          continuation.resumeWithException(transportFailure("capture_failed", error))
        }
        // 描述符本地副本不归这里关闭：AccessibilityScreenshotWriter 在
        // commit / abort 时统一收尾，避免两个 owner 重复关闭。
      }
    }
  }

  // ---- 小红书步骤（原生步骤已迁入助手进程，这里只转发） ----

  suspend fun beginXiaohongshuStep(): String {
    val bound = awaitService()
    return onBoundService(bound) { assistant ->
      check(assistantConnected) { "无障碍助手未连接" }
      val result = assistant.beginXiaohongshuStep()
      AssistantBundles.errorOf(result)?.let { (code, message) ->
        throw AccessibilityAssistantException(code, message)
      }
      val id = result.getString(AssistantBundles.KEY_RESERVATION_ID)
        ?: throw AccessibilityAssistantException("step_unavailable", "无障碍助手没有返回执行预约")
      remoteReservation = id
      id
    }
  }

  suspend fun cancelXiaohongshuStep(reservationId: String) {
    suspendCancellableCoroutine<Unit> { continuation ->
      executor.execute {
        try {
          if (remoteReservation == reservationId) {
            service?.cancelXiaohongshuStep(reservationId)
            remoteReservation = null
          }
          continuation.resume(Unit)
        } catch (error: Exception) {
          continuation.resumeWithException(transportFailure("step_unavailable", error))
        }
      }
    }
  }

  /**
   * 转发一个小红书步骤。连接在「发布」步骤回执前丢失时返回
   * publish_outcome_unknown，绝不自动重放；其他步骤返回 not_completed。
   */
  suspend fun executeXiaohongshuStep(
    reservationId: String,
    actor: String,
    command: Map<String, Any?>,
  ): Map<String, Any?> {
    val bound = awaitService()
    return suspendCancellableCoroutine { continuation ->
      executor.execute {
        val operation = command["operation"] as? String
        if (!continuation.isActive) return@execute
        if (!assistantConnected || bound.generation != generation || remoteReservation != reservationId) {
          continuation.resume(lostReplyStepResult(operation, "执行预约已失效", dispatched = false))
          return@execute
        }
        val call = ActiveCall {
          // 断连/切换时按回执丢失处理：发布步骤只能报结果未知，绝不重放。
          if (continuation.isActive) {
            continuation.resume(lostReplyStepResult(operation, "连接已结束"))
          }
        }
        activeCalls.add(call)
        continuation.invokeOnCancellation { executor.execute { activeCalls.remove(call) } }
        val callback = object : IXiaohongshuStepCallback.Stub() {
          override fun onStepResult(result: Bundle) {
            executor.execute {
              activeCalls.remove(call)
              if (bound.generation != generation || !continuation.isActive) {
                return@execute
              }
              if (remoteReservation == reservationId) remoteReservation = null
              val rejection = AssistantBundles.errorOf(result)
              continuation.resume(if (rejection == null) {
                AssistantBundles.bundleToMap(result)
              } else {
                lostReplyStepResult(operation, rejection.second, dispatched = false)
              })
            }
          }
        }
        try {
          bound.service.executeXiaohongshuStep(
            reservationId,
            actor,
            AssistantBundles.mapToBundle(command),
            callback,
          )
        } catch (error: Exception) {
          activeCalls.remove(call)
          continuation.resume(lostReplyStepResult(operation, error.message ?: "无障碍助手连接中断"))
        }
      }
    }
  }

  /** 回执丢失时的保守结果：发布步骤可能已派发，只能报结果未知。 */
  private fun lostReplyStepResult(operation: String?, reason: String, dispatched: Boolean = true): Map<String, Any?> {
    val publish = dispatched && operation == "publish"
    return mapOf(
      "status" to if (publish) "publish_outcome_unknown" else "not_completed",
      "step" to operation,
      "reason" to "无障碍助手连接中断，$reason；请先只读确认页面，不自动重试",
      "page" to mapOf(
        "kind" to "unavailable",
        "label" to "当前窗口无法可靠读取",
        "packageName" to null,
        "windowId" to null,
        "reliable" to false,
        "keyboardVisible" to false,
        "issue" to reason,
        "availableActions" to emptyList<String>(),
        "fields" to emptyList<Map<String, Any?>>(),
        "visibleLabels" to emptyList<String>(),
      ),
      "actionAttempted" to publish,
      "publishAttempted" to publish,
    )
  }

  // ---- 绑定与连接迁移（全部在 executor 上） ----

  private fun ensureBoundLocked() {
    if (connection != null) {
      return
    }
    val installation = installationStatus()
    if (!installation.installed || !installation.signatureMatch) {
      drainPending(AccessibilityAssistantException("assistant_unavailable", "助手已卸载或签名不匹配"))
      return
    }
    val intent = Intent().apply {
      component = ComponentName(helperPackage, AssistantContract.BINDER_SERVICE_CLASS)
    }
    val binding = createConnection()
    connection = binding
    try {
      if (!appContext.bindService(intent, binding, Context.BIND_AUTO_CREATE)) {
        releaseBindingLocked()
      } else {
        executor.schedule({
          if (connection === binding && service == null) releaseBindingLocked()
        }, BIND_TIMEOUT_MS, TimeUnit.MILLISECONDS)
      }
    } catch (error: Exception) {
      releaseBindingLocked(transportFailure("assistant_unavailable", error))
    }
  }

  private fun createConnection() = object : ServiceConnection {
    override fun onServiceConnected(name: ComponentName, binder: IBinder) {
      executor.execute {
        if (connection !== this) return@execute
        val assistant = IAccessibilityAssistant.Stub.asInterface(binder)
        service = assistant
        generation += 1
        lastFact = null
        lastFactRevision = -1L
        try {
          val shake = AssistantBundles.bundleToHandshake(
            assistant.handshake(AssistantContract.VERSION, appContext.packageName),
          )
          handshake = shake
          if (shake.contractVersion != AssistantContract.VERSION) {
            drainPending(null)
            return@execute
          }
          val token = Binder()
          assistant.attachClientProcess(token)
          processToken = token
          if (wantWindowFacts) {
            subscribeWindowFactsLocked()
          }
          drainPending(null)
        } catch (error: Exception) {
          releaseBindingLocked(transportFailure("assistant_unavailable", error))
        }
      }
    }

    override fun onServiceDisconnected(name: ComponentName) {
      executor.execute {
        if (connection === this) markDisconnectedLocked()
      }
    }

    override fun onBindingDied(name: ComponentName) {
      executor.execute {
        if (connection !== this) return@execute
        releaseBindingLocked()
        if (wantWindowFacts) ensureBoundLocked()
      }
    }

    override fun onNullBinding(name: ComponentName) {
      executor.execute {
        if (connection === this) releaseBindingLocked()
      }
    }
  }

  /**
   * 用户切换 Provider 离开助手：结束全部在途请求并解除绑定。
   * 迟到的回执由代际检查丢弃；重选助手后从全新握手与首帧重新开始。
   */
  suspend fun resetAfterProviderSwitch() = suspendCancellableCoroutine<Unit> { continuation ->
    executor.execute {
      wantWindowFacts = false
      try {
        processToken?.let { service?.detachClientProcess(it) }
      } catch (error: android.os.RemoteException) {
        // Binder 已断开，助手通过客户端 token 的生命周期收尾。
      } finally {
        releaseBindingLocked()
        continuation.resume(Unit)
      }
    }
  }

  private fun releaseBindingLocked(error: Exception? = null) {
    val binding = connection
    connection = null
    markDisconnectedLocked(error)
    if (binding != null) runCatching { appContext.unbindService(binding) }
  }

  /** 断连：递增代际、结束在途请求、清事实并通知消费者；不重放任何动作。 */
  private fun markDisconnectedLocked(error: Exception? = null) {
    service = null
    remoteReservation = null
    generation += 1
    handshake = null
    processToken = null
    windowCallback = null
    lastFact = null
    lastFactRevision = -1L
    drainPending(
      error ?: AccessibilityAssistantException(
        "assistant_disconnected",
        "无障碍助手连接已断开",
      ),
    )
    onAssistantConnectionFact(false)
  }

  /** 助手无障碍服务连接事实变化：先更新诊断与快照来源，再通知订阅者。 */
  private fun onAssistantConnectionFact(connected: Boolean) {
    if (assistantConnected == connected) return
    val changedAt = System.currentTimeMillis()
    assistantConnected = connected
    if (connected) {
      DeviceObserverConnectionStore.recordConnected(appContext, changedAt)
    } else {
      lastFact = null
      remoteReservation = null
      val interrupted = activeCalls.toList()
      activeCalls.clear()
      interrupted.forEach { it.fail() }
      DeviceObserverConnectionStore.recordDisconnected(appContext, changedAt)
      DeviceWindowObservationSource.registerSnapshotProvider(DeviceWindowFactOrigin.REMOTE, null)
    }
    DeviceWindowObservationSource.publishConnectionState(
      DeviceWindowFactOrigin.REMOTE,
      DeviceObserverConnectionState(connected = connected, changedAtEpochMs = changedAt),
    )
  }

  private fun subscribeWindowFactsLocked() {
    val assistant = service ?: return
    val currentGeneration = generation
    val callback = object : IWindowFactCallback.Stub() {
      override fun onConnectionState(connected: Boolean, changedAtEpochMs: Long) {
        executor.execute {
          if (currentGeneration != generation) {
            return@execute
          }
          if (!connected) onAssistantConnectionFact(false)
        }
      }

      override fun onWindowFact(windowFact: Bundle) {
        executor.execute {
          if (currentGeneration != generation) {
            return@execute
          }
          val fact = AssistantBundles.bundleToWindowFact(windowFact)
          // revision 单调递增：旧快照不得覆盖新事件，重连后的首帧也不例外。
          if (fact.revision <= lastFactRevision) {
            return@execute
          }
          lastFactRevision = fact.revision
          lastFact = fact
          val state = fact.toDeviceWindowState()
          DeviceObserverConnectionStore.recordWindowState(appContext, state)
          DeviceWindowObservationSource.registerSnapshotProvider(DeviceWindowFactOrigin.REMOTE) {
            lastFact?.toDeviceWindowState()
          }
          onAssistantConnectionFact(true)
          DeviceWindowObservationSource.publishWindowState(DeviceWindowFactOrigin.REMOTE, state)
        }
      }
    }
    try {
      assistant.subscribeWindowFacts(callback)
      windowCallback = callback
    } catch (error: Exception) {
      // 订阅失败按断连处理，下一轮换绑/重试时恢复；不半挂着假订阅。
      releaseBindingLocked(transportFailure("assistant_unavailable", error))
    }
  }

  private suspend fun awaitService(): BoundService =
    withTimeoutOrNull(BIND_TIMEOUT_MS) { awaitServiceInternal(requireCompatible = true) }
      ?: throw AccessibilityAssistantException("assistant_unavailable", "等待无障碍助手连接超时")

  private suspend fun awaitServiceInternal(requireCompatible: Boolean): BoundService =
    suspendCancellableCoroutine { continuation ->
    executor.execute {
      if (!continuation.isActive) return@execute
      val current = service
      val currentHandshake = handshake
      if (current != null && currentHandshake != null &&
        (!requireCompatible || currentHandshake.contractVersion == AssistantContract.VERSION)
      ) {
        continuation.resume(BoundService(current, generation))
        return@execute
      }
      val installation = installationStatus()
      when {
        !installation.installed -> continuation.resumeWithException(
          AccessibilityAssistantException(
            "assistant_not_installed",
            "尚未安装 RavenCat 无障碍助手",
          ),
        )
        !installation.signatureMatch -> continuation.resumeWithException(
          AccessibilityAssistantException(
            "signature_mismatch",
            "无障碍助手签名与 RavenCat 不一致，请安装配套版本",
          ),
        )
        currentHandshake != null &&
          currentHandshake.contractVersion != AssistantContract.VERSION ->
          continuation.resumeWithException(
            AccessibilityAssistantException(
              "version_mismatch",
              "无障碍助手契约版本不兼容，请升级无障碍助手",
            ),
          )
        else -> {
          val request = PendingServiceRequest(requireCompatible) { assistant, error ->
              if (assistant != null) {
                continuation.resume(BoundService(assistant, generation))
              } else {
                continuation.resumeWithException(
                  error
                    ?: AccessibilityAssistantException(
                      "assistant_unavailable",
                      "无障碍助手暂不可用",
                    ),
                )
              }
          }
          pending.addLast(request)
          continuation.invokeOnCancellation {
            executor.execute {
              pending.remove(request)
              if (pending.isEmpty() && service == null) releaseBindingLocked()
            }
          }
          ensureBoundLocked()
        }
      }
    }
  }

  private fun drainPending(error: Exception?) {
    val waiting = pending.toList()
    pending.clear()
    val assistant = service.takeIf { error == null }
    waiting.forEach { request ->
      if (request.requireCompatible && assistant != null && handshake?.contractVersion != AssistantContract.VERSION) {
        request.deliver(null, AccessibilityAssistantException("version_mismatch", "无障碍助手契约版本不兼容"))
      } else {
        request.deliver(assistant, error)
      }
    }
  }

  private suspend fun <T> onBoundService(bound: BoundService, call: (IAccessibilityAssistant) -> T): T =
    suspendCancellableCoroutine { continuation ->
      executor.execute {
        if (!continuation.isActive) return@execute
        if (bound.generation != generation) {
          continuation.resumeWithException(AccessibilityAssistantException("assistant_disconnected", "无障碍助手连接已结束"))
          return@execute
        }
        try {
          continuation.resume(call(bound.service))
        } catch (error: Exception) {
          continuation.resumeWithException(transportFailure("assistant_unavailable", error))
        }
      }
    }

  private fun deliverResult(
    result: Bundle,
    payloadKey: String,
    continuation: kotlin.coroutines.Continuation<Map<String, Any?>>,
    exceptionFactory: (String, String) -> Exception,
  ) {
    val error = AssistantBundles.errorOf(result)
    if (error != null) {
      continuation.resumeWithException(exceptionFactory(error.first, error.second))
      return
    }
    val payload = result.getBundle(payloadKey)
    if (payload == null) {
      continuation.resumeWithException(
        exceptionFactory("assistant_unavailable", "无障碍助手返回了空结果")
      )
      return
    }
    continuation.resume(AssistantBundles.bundleToMap(payload))
  }

  private fun transportFailure(code: String, error: Exception): Exception {
    return when (error) {
      is AccessibilityAssistantException -> error
      else -> AccessibilityAssistantException(
        code,
        error.message ?: "无障碍助手跨进程调用失败（${error.javaClass.simpleName}）",
      )
    }
  }

  private data class BoundService(
    val service: IAccessibilityAssistant,
    val generation: Long,
  )

  companion object {
    private const val BIND_TIMEOUT_MS = 4_000L
    @Volatile
    private var instance: AccessibilityAssistantClient? = null

    fun get(context: Context): AccessibilityAssistantClient {
      return instance ?: synchronized(this) {
        instance ?: AccessibilityAssistantClient(context).also { instance = it }
      }
    }
  }
}

/** 助手安装事实：包名、是否安装、签名是否与本应用一致、版本。 */
data class AccessibilityAssistantInstallation(
  val helperPackageName: String,
  val installed: Boolean,
  val signatureMatch: Boolean,
  val versionName: String?,
  val versionCode: Long?,
)

/** 助手 IPC 层错误；code 供桥接层映射为既有 CodedException。 */
class AccessibilityAssistantException(
  val code: String,
  message: String,
) : Exception(message)

private fun AssistantWindowFact.toDeviceWindowState(): DeviceWindowState {
  return DeviceWindowState(
    packageName = packageName,
    windowId = windowId,
    title = title,
    detectionReliable = detectionReliable,
    checkedAtEpochMs = checkedAtEpochMs,
    source = source,
  )
}
