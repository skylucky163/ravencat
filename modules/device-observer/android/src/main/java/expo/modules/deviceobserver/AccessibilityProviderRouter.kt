package expo.modules.deviceobserver

import android.content.Context
import android.database.ContentObserver
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import com.skylucky.kimiphone.accessibility.contract.AssistantContract
import com.skylucky.kimiphone.accessibility.core.service.RavenCatAccessibilityCoreService
import com.skylucky.kimiphone.accessibility.core.window.DeviceWindowState as CoreWindowState
import com.skylucky.kimiphone.accessibility.core.xhs.XiaohongshuNoteAutomation
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.job
import kotlinx.coroutines.joinAll
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

/** 无障碍能力来源：内置服务（默认）或独立无障碍助手；同一时刻只有一个生效。 */
enum class AccessibilityProvider(val key: String) {
  BUILTIN("builtin"),
  ASSISTANT("assistant"),
  ;

  companion object {
    fun fromKey(key: String?): AccessibilityProvider {
      return entries.firstOrNull { it.key == key } ?: BUILTIN
    }
  }
}

/**
 * 用户显式选择的 Provider 持久化。默认内置：完全没装助手时，
 * 直接授权 RavenCat 即可使用全部能力。
 */
internal object AccessibilityProviderStore {
  private const val PREFERENCES_NAME = "device_accessibility_provider"
  private const val KEY_PROVIDER = "provider"

  fun read(context: Context): AccessibilityProvider {
    val key = context
      .getSharedPreferences(PREFERENCES_NAME, Context.MODE_PRIVATE)
      .getString(KEY_PROVIDER, null)
    return AccessibilityProvider.fromKey(key)
  }

  fun write(context: Context, provider: AccessibilityProvider) {
    check(
      context
        .getSharedPreferences(PREFERENCES_NAME, Context.MODE_PRIVATE)
        .edit()
        .putString(KEY_PROVIDER, provider.key)
        .commit(),
    ) { "无法保存无障碍能力来源选择" }
  }
}

/**
 * Provider 路由与切换的唯一 owner。
 *
 * 切换语义（对应「切换时结束旧请求、清除旧窗口状态」）：
 * 先暂停窗口事实并结束旧来源的观察及动作预约，再保存新选择、开放对应事实源。
 * 助手的窗口事实从首帧恢复；内置始终可以在选中后现场读取快照。
 *
 * 本对象也供 device-control 初始化事实源、选择小红书预约的来源。
 */
object AccessibilityProviderRouter {
  private val lock = Any()
  private val switchMutex = Mutex()
  private val observations = mutableSetOf<Job>()
  private var localBridgeStarted = false
  @Volatile private var switching = false

  fun current(context: Context): AccessibilityProvider {
    return AccessibilityProviderStore.read(context)
  }

  /**
   * 让当前 Provider 的事实流就位：内置服务由系统推送，无须绑定；
   * 助手按需建立 IPC 订阅。模块加载与原生 runtime 启动都应调用。
   */
  fun ensureFacts(context: Context) {
    synchronized(lock) {
      if (!switching) activateLocked(context.applicationContext, current(context))
    }
  }

  suspend fun switch(context: Context, provider: AccessibilityProvider) = switchMutex.withLock {
    val previous = current(context)
    if (previous == provider) return@withLock
    val client = AccessibilityAssistantClient.get(context)
    if (provider == AccessibilityProvider.ASSISTANT) {
      val state = client.probe()
      // 选择只依赖已验证的助手握手。系统可以随时关闭服务，实际操作仍按当时的授权和连接准入。
      check(state?.contractVersion == AssistantContract.VERSION) {
        "请先安装签名和版本匹配的无障碍助手并确认可以连接"
      }
    }
    val oldObservations = synchronized(lock) {
      switching = true
      DeviceWindowObservationSource.suspendOrigin()
      observations.toList()
    }
    withContext(NonCancellable) {
      try {
        oldObservations.forEach { it.cancel(CancellationException("无障碍来源已切换")) }
        when (previous) {
          AccessibilityProvider.ASSISTANT -> client.resetAfterProviderSwitch()
          AccessibilityProvider.BUILTIN -> XiaohongshuNoteAutomation.cancelActiveRun()
        }
        oldObservations.joinAll()
        AccessibilityProviderStore.write(context, provider)
      } finally {
        synchronized(lock) {
          switching = false
          activateLocked(context.applicationContext, current(context))
        }
      }
    }
  }

  private fun activateLocked(context: Context, provider: AccessibilityProvider) {
    DeviceWindowObservationSource.setActiveOrigin(provider.factOrigin)
    startLocalBridgeLocked(context)
    if (provider == AccessibilityProvider.ASSISTANT) {
      AccessibilityAssistantClient.get(context).ensureWindowFactsSubscription()
    }
    publishConnectionFactLocked(context, provider)
  }

  internal suspend fun <T> observe(context: Context, read: suspend (AccessibilityProvider) -> T): T =
    coroutineScope {
      val job = coroutineContext.job
      val provider = synchronized(lock) {
        check(!switching) { "正在切换无障碍来源" }
        observations.add(job)
        current(context)
      }
      try {
        read(provider)
      } finally {
        synchronized(lock) { observations.remove(job) }
      }
    }

  fun beginBuiltinStepIfSelected(context: Context): String? = synchronized(lock) {
    check(!switching) { "正在切换无障碍来源" }
    if (current(context) == AccessibilityProvider.BUILTIN) XiaohongshuNoteAutomation.begin() else null
  }

  data class ServiceState(val provider: AccessibilityProvider, val enabled: Boolean, val connected: Boolean)

  fun selectedServiceState(context: Context): ServiceState {
    val provider = current(context)
    val client = AccessibilityAssistantClient.get(context)
    val enabled = when (provider) {
      AccessibilityProvider.BUILTIN -> client.isBuiltinAuthorized()
      AccessibilityProvider.ASSISTANT -> client.isAssistantAuthorized()
    }
    return ServiceState(provider, enabled, !switching && isConnected(context, provider))
  }

  /** 系统开关和服务连接分两步变化。只通知界面重读事实，避免把任一事件当作可用凭据。 */
  fun observeServiceChanges(context: Context, onChanged: () -> Unit): DeviceWindowObservationSubscription {
    val resolver = context.applicationContext.contentResolver
    val main = Handler(Looper.getMainLooper())
    val observer = object : ContentObserver(main) {
      @Volatile var active = true
      override fun onChange(selfChange: Boolean) {
        if (active) onChanged()
      }
    }
    resolver.registerContentObserver(
      Settings.Secure.getUriFor(Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES), false, observer,
    )
    val connection = DeviceWindowObservationSource.subscribeConnection { main.post { observer.onChange(false) } }
    return DeviceWindowObservationSubscription {
      observer.active = false
      connection.cancel()
      resolver.unregisterContentObserver(observer)
    }
  }

  private fun isConnected(context: Context, provider: AccessibilityProvider): Boolean =
    when (provider) {
      AccessibilityProvider.BUILTIN -> RavenCatAccessibilityCoreService.isConnected()
      AccessibilityProvider.ASSISTANT ->
        AccessibilityAssistantClient.get(context).isAssistantConnected()
    }

  private fun publishConnectionFactLocked(context: Context, provider: AccessibilityProvider) {
    DeviceWindowObservationSource.publishConnectionState(
      provider.factOrigin,
      DeviceObserverConnectionState(
        connected = isConnected(context, provider),
        changedAtEpochMs = System.currentTimeMillis(),
      ),
    )
  }

  /**
   * 内置服务的事实经 core 事件源桥接进主应用事件源；只桥接一次。
   * Provider 门控决定这些事实何时对消费者可见。
   */
  private fun startLocalBridgeLocked(context: Context) {
    if (localBridgeStarted) {
      return
    }
    localBridgeStarted = true
    val coreSource =
      com.skylucky.kimiphone.accessibility.core.window.DeviceWindowObservationSource
    DeviceWindowObservationSource.registerSnapshotProvider(DeviceWindowFactOrigin.LOCAL) {
      RavenCatAccessibilityCoreService.connectedInstance()
        ?.snapshotCurrentWindow()
        ?.toDeviceWindowState()
    }
    coreSource.subscribeConnection { state ->
      if (state.connected) {
        DeviceObserverConnectionStore.recordConnected(context, state.changedAtEpochMs)
      } else {
        DeviceObserverConnectionStore.recordDisconnected(context, state.changedAtEpochMs)
      }
      DeviceWindowObservationSource.publishConnectionState(
        DeviceWindowFactOrigin.LOCAL,
        DeviceObserverConnectionState(state.connected, state.changedAtEpochMs),
      )
    }
    coreSource.subscribeWindow { state ->
      val mapped = state.toDeviceWindowState()
      DeviceObserverConnectionStore.recordWindowState(context, mapped)
      DeviceWindowObservationSource.publishWindowState(
        DeviceWindowFactOrigin.LOCAL,
        mapped,
      )
    }
  }

  private val AccessibilityProvider.factOrigin: DeviceWindowFactOrigin
    get() = when (this) {
      AccessibilityProvider.BUILTIN -> DeviceWindowFactOrigin.LOCAL
      AccessibilityProvider.ASSISTANT -> DeviceWindowFactOrigin.REMOTE
    }
}

internal fun CoreWindowState.toDeviceWindowState(): DeviceWindowState {
  return DeviceWindowState(
    packageName = packageName,
    windowId = windowId,
    title = title,
    detectionReliable = detectionReliable,
    checkedAtEpochMs = checkedAtEpochMs,
    source = source,
  )
}
