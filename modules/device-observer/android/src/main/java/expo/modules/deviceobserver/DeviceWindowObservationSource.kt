package expo.modules.deviceobserver

import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.logging.Level
import java.util.logging.Logger

/** 取消一次 Device Observer 原生订阅；幂等，且不影响其他订阅者。 */
fun interface DeviceWindowObservationSubscription {
  fun cancel()
}

/** 仅描述 Device Observer 连接事实变化，不承载 RavenCat 业务语义。 */
data class DeviceObserverConnectionState(
  val connected: Boolean,
  val changedAtEpochMs: Long,
)

/**
 * 事实来源：内置无障碍服务（进程内）或独立助手（跨进程）。
 * Provider 路由通过 [DeviceWindowObservationSource.setActiveOrigin] 门控，
 * 非选中来源迟到的发布一律丢弃，不允许旧服务覆盖新服务的事实。
 */
enum class DeviceWindowFactOrigin {
  LOCAL,
  REMOTE,
}

/**
 * Device Observer 原生多订阅者事件源。
 *
 * AccessibilityService 只向这里 publish 窗口与连接事实；Expo bridge、
 * 未来的 Device Control runtime 都是普通订阅者，互不覆盖。
 *
 * 这里只分发事实，不缓存事件（订阅前发生的事件不会补发），也不理解任何业务。
 */
object DeviceWindowObservationSource {
  private val windowSubscribers = CopyOnWriteArrayList<(DeviceWindowState) -> Unit>()
  private val connectionSubscribers =
    CopyOnWriteArrayList<(DeviceObserverConnectionState) -> Unit>()
  private val snapshotProviders =
    ConcurrentHashMap<DeviceWindowFactOrigin, () -> DeviceWindowState?>()

  @Volatile
  private var activeOrigin: DeviceWindowFactOrigin? = DeviceWindowFactOrigin.LOCAL

  /** 由 Provider 路由在切换时调整；不在路由之外的任何地方修改。 */
  @Synchronized
  internal fun setActiveOrigin(origin: DeviceWindowFactOrigin) {
    activeOrigin = origin
  }

  @Synchronized
  internal fun suspendOrigin() {
    if (activeOrigin == null) return
    activeOrigin = null
    notifyConnection(DeviceObserverConnectionState(false, System.currentTimeMillis()))
  }

  /** 订阅窗口事实；订阅方需自行配合 [currentWindowState] 读取初始快照。 */
  fun subscribeWindow(
    listener: (DeviceWindowState) -> Unit,
  ): DeviceWindowObservationSubscription {
    windowSubscribers.add(listener)
    return DeviceWindowObservationSubscription {
      windowSubscribers.remove(listener)
    }
  }

  /** 订阅连接事实变化。 */
  fun subscribeConnection(
    listener: (DeviceObserverConnectionState) -> Unit,
  ): DeviceWindowObservationSubscription {
    connectionSubscribers.add(listener)
    return DeviceWindowObservationSubscription {
      connectionSubscribers.remove(listener)
    }
  }

  /** 读取当前选中来源的窗口快照；来源未连接时返回 unknown，不产生事件、不写诊断。 */
  fun currentWindowState(): DeviceWindowState {
    val origin = activeOrigin ?: return DeviceWindowState.unknown()
    return snapshotProviders[origin]?.invoke() ?: DeviceWindowState.unknown()
  }

  /** 各来源分别注册自己的快照读取入口；读取永远走当前选中来源。 */
  internal fun registerSnapshotProvider(
    origin: DeviceWindowFactOrigin,
    provider: (() -> DeviceWindowState?)?,
  ) {
    if (provider == null) {
      snapshotProviders.remove(origin)
    } else {
      snapshotProviders[origin] = provider
    }
  }

  /** 只分发当前选中来源的事实；旧来源迟到的发布直接丢弃。 */
  @Synchronized
  internal fun publishWindowState(origin: DeviceWindowFactOrigin, state: DeviceWindowState) {
    if (origin != activeOrigin) {
      return
    }
    windowSubscribers.forEach { listener ->
      try {
        listener(state)
      } catch (error: Exception) {
        logDispatchFailure("window", error)
      }
    }
  }

  @Synchronized
  internal fun publishConnectionState(
    origin: DeviceWindowFactOrigin,
    state: DeviceObserverConnectionState,
  ) {
    if (origin != activeOrigin) {
      return
    }
    notifyConnection(state)
  }

  private fun notifyConnection(state: DeviceObserverConnectionState) {
    connectionSubscribers.forEach { listener ->
      try {
        listener(state)
      } catch (error: Exception) {
        logDispatchFailure("connection", error)
      }
    }
  }

  /**
   * 单个 subscriber 抛异常时记录并继续分发，保证一个失效 listener
   * 不会中断其他 subscriber，也不会把异常传播回 AccessibilityService 发布链。
   * 不重试、不自动取消订阅、不做业务兜底。
   */
  private fun logDispatchFailure(kind: String, error: Exception) {
    Logger.getLogger(DeviceWindowObservationSource::class.java.name).log(
      Level.SEVERE,
      "device observer $kind subscriber failed",
      error,
    )
  }
}
