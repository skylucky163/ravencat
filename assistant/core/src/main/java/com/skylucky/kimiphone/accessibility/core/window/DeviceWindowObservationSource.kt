package com.skylucky.kimiphone.accessibility.core.window

import com.skylucky.kimiphone.accessibility.contract.AssistantWindowFact
import java.util.concurrent.CopyOnWriteArrayList
import java.util.logging.Level
import java.util.logging.Logger

/** 取消一次无障碍能力原生订阅；幂等，且不影响其他订阅者。 */
fun interface DeviceWindowObservationSubscription {
  fun cancel()
}

/** 仅描述无障碍服务连接事实变化，不承载 RavenCat 业务语义。 */
data class DeviceObserverConnectionState(
  val connected: Boolean,
  val changedAtEpochMs: Long,
)

/**
 * 进程内窗口事实多订阅者事件源，主应用与独立助手复用同一份。
 *
 * AccessibilityService 只向这里 publish 窗口与连接事实；助手 APK 的
 * AssistantBinderService 是普通订阅者，把事实扇出给跨进程 RemoteCallbackList。
 *
 * 这里只分发事实，不理解任何业务。最新事实与连接状态保存在 volatile 字段中，
 * 供 Binder 线程无锁读取（getCurrentWindowFact 与订阅首帧），不要求先订阅。
 */
object DeviceWindowObservationSource {
  // IPC 排序跨无障碍服务实例；截图仍使用单个服务实例的窗口 revision。
  private var factRevision = 0L
  private val windowSubscribers = CopyOnWriteArrayList<(DeviceWindowState) -> Unit>()
  private val connectionSubscribers =
    CopyOnWriteArrayList<(DeviceObserverConnectionState) -> Unit>()

  @Volatile
  private var lastFact: AssistantWindowFact? = null

  @Volatile
  private var lastConnection = DeviceObserverConnectionState(
    connected = false,
    changedAtEpochMs = 0L,
  )

  /** 订阅窗口事实；订阅方需自行配合 [currentFact] 读取初始快照。 */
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

  /** 最近一次发布的窗口事实（含 tracker revision）；服务未发布过时为 null。 */
  fun currentFact(): AssistantWindowFact? = lastFact

  /** 最近一次连接事实；进程尚未连接过服务时 connected=false。 */
  fun currentConnection(): DeviceObserverConnectionState = lastConnection

  fun isConnected(): Boolean = lastConnection.connected

  internal fun publishWindowState(state: DeviceWindowState) {
    lastFact = AssistantWindowFact(
      packageName = state.packageName,
      windowId = state.windowId,
      title = state.title,
      detectionReliable = state.detectionReliable,
      checkedAtEpochMs = state.checkedAtEpochMs,
      source = state.source,
      revision = ++factRevision,
    )
    windowSubscribers.forEach { listener ->
      try {
        listener(state)
      } catch (error: Exception) {
        logDispatchFailure("window", error)
      }
    }
  }

  internal fun publishConnectionState(state: DeviceObserverConnectionState) {
    if (!state.connected) lastFact = null
    lastConnection = state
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
      "accessibility core $kind subscriber failed",
      error,
    )
  }
}
