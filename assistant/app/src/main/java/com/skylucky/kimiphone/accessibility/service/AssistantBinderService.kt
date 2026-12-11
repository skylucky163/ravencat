package com.skylucky.kimiphone.accessibility.service

import android.app.Service
import android.content.ComponentName
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Binder
import android.os.Bundle
import android.os.DeadObjectException
import android.os.IBinder
import android.os.ParcelFileDescriptor
import android.os.RemoteCallbackList
import android.provider.Settings
import com.skylucky.kimiphone.accessibility.contract.AssistantBundles
import com.skylucky.kimiphone.accessibility.contract.AssistantContract
import com.skylucky.kimiphone.accessibility.contract.IAccessibilityAssistant
import com.skylucky.kimiphone.accessibility.contract.IScreenshotCallback
import com.skylucky.kimiphone.accessibility.contract.ISemanticSnapshotCallback
import com.skylucky.kimiphone.accessibility.contract.IWindowFactCallback
import com.skylucky.kimiphone.accessibility.contract.IXiaohongshuStepCallback
import com.skylucky.kimiphone.accessibility.core.screenshot.AssistantScreenshotWriter
import com.skylucky.kimiphone.accessibility.core.screenshot.CapturedScreenshotMetadata
import com.skylucky.kimiphone.accessibility.core.screenshot.DeviceScreenshotWindowFence
import com.skylucky.kimiphone.accessibility.core.semantic.DeviceSemanticSnapshot
import com.skylucky.kimiphone.accessibility.core.service.AssistantIpcException
import com.skylucky.kimiphone.accessibility.core.service.RavenCatAccessibilityCoreService
import com.skylucky.kimiphone.accessibility.core.window.DeviceWindowIdentity
import com.skylucky.kimiphone.accessibility.core.window.DeviceWindowObservationSource
import com.skylucky.kimiphone.accessibility.core.window.DeviceWindowObservationSubscription
import com.skylucky.kimiphone.accessibility.core.window.DeviceWindowState
import com.skylucky.kimiphone.accessibility.core.xhs.XiaohongshuNoteAutomation
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * 助手对外 Binder 宿主：IAccessibilityAssistant 契约的唯一实现。
 *
 * 两道调用方闸：manifest 的 signature 级权限是第一道，这里按 uid 复核包名是第二道。
 * 小红书步骤执行与无障碍服务共用主线程（手势/节点 API 的既有线程约定）；
 * 一次性结果全部经回调返回，Binder 线程不阻塞。
 */
class AssistantBinderService : Service() {
  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
  private val windowFactCallbacks = RemoteCallbackList<IWindowFactCallback>()

  /** callingUid → 小红书执行预约；进程 token 死亡时据此取消。 */
  private val reservations = HashMap<Int, String>()
  private data class ClientProcess(val token: IBinder, val death: IBinder.DeathRecipient)
  private val clientProcesses = HashMap<Int, ClientProcess>()

  private var windowSubscription: DeviceWindowObservationSubscription? = null
  private var connectionSubscription: DeviceWindowObservationSubscription? = null

  override fun onCreate() {
    super.onCreate()
    // 事件源 → RemoteCallbackList 的桥接在本 Service 生命周期内只注册一次。
    windowSubscription = DeviceWindowObservationSource.subscribeWindow {
      // publishWindowState 先更新 volatile lastFact 再扇出，这里读到的就是本条事实。
      val fact = DeviceWindowObservationSource.currentFact() ?: return@subscribeWindow
      val payload = AssistantBundles.windowFactToBundle(fact)
      broadcastWindowFacts { callback -> callback.onWindowFact(payload) }
    }
    connectionSubscription = DeviceWindowObservationSource.subscribeConnection { state ->
      broadcastWindowFacts { callback ->
        callback.onConnectionState(state.connected, state.changedAtEpochMs)
      }
    }
  }

  override fun onBind(intent: Intent?): IBinder = binder

  override fun onDestroy() {
    windowSubscription?.cancel()
    connectionSubscription?.cancel()
    windowFactCallbacks.kill()
    scope.cancel()
    synchronized(reservations) {
      clientProcesses.values.forEach { it.token.unlinkToDeath(it.death, 0) }
      clientProcesses.clear()
      reservations.values.forEach(XiaohongshuNoteAutomation::cancel)
      reservations.clear()
    }
    super.onDestroy()
  }

  // ---- 调用方复核与订阅扇出 ----

  /** manifest 的 signature 权限之外的显式包名复核；返回通过校验的 callingUid。 */
  private fun requireAuthorizedCaller(): Int {
    val callingUid = Binder.getCallingUid()
    val callerPackages = packageManager.getPackagesForUid(callingUid).orEmpty()
    if (AssistantContract.expectedClientPackage(packageName) !in callerPackages) {
      throw SecurityException("未授权的调用方")
    }
    return callingUid
  }

  private fun closeClientProcess(uid: Int, token: IBinder) {
    synchronized(reservations) {
      val client = clientProcesses[uid]?.takeIf { it.token === token } ?: return
      clientProcesses.remove(uid)
      client.token.unlinkToDeath(client.death, 0)
      reservations.remove(uid)
      XiaohongshuNoteAutomation.cancelActiveRun()
    }
  }

  /** 单个订阅者失效不中断其余派发；死亡回调由 RemoteCallbackList 自动清理。 */
  private inline fun broadcastWindowFacts(deliver: (IWindowFactCallback) -> Unit) {
    val count = windowFactCallbacks.beginBroadcast()
    try {
      for (index in 0 until count) {
        try {
          deliver(windowFactCallbacks.getBroadcastItem(index))
        } catch (ignored: Exception) {
        }
      }
    } finally {
      windowFactCallbacks.finishBroadcast()
    }
  }

  // ---- 一次性调用的具体执行（都在主线程 scope 上） ----

  private fun isAccessibilityServiceEnabled(): Boolean {
    val enabled = Settings.Secure.getString(
      contentResolver,
      Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES,
    ) ?: return false
    val component = ComponentName(this, RavenCatAccessibilityService::class.java)
    val longName = component.flattenToString()
    val shortName = component.flattenToShortString()
    return enabled.split(':').any { it == longName || it == shortName }
  }

  private fun readSemanticSnapshotNow(expectedWindow: Bundle): DeviceSemanticSnapshot {
    val service = RavenCatAccessibilityCoreService.connectedInstance()
      ?: throw AssistantIpcException(
        "accessibility_disconnected",
        "设备观察无障碍服务当前未连接",
      )
    val (packageName, windowId) = AssistantBundles.bundleToExpectedWindow(expectedWindow)
    val expectedPackage = packageName?.trim()?.takeIf { it.isNotEmpty() }
      ?: throw AssistantIpcException(
        "window_unavailable",
        "语义读取请求缺少有效的窗口包名",
      )
    if (windowId < 0) {
      throw AssistantIpcException(
        "window_unavailable",
        "语义读取请求缺少有效的窗口 ID",
      )
    }
    return service.readSemanticSnapshot(DeviceWindowIdentity(expectedPackage, windowId))
  }

  private fun parseExpectedWindowIdentity(bundle: Bundle): DeviceWindowIdentity {
    val (packageName, windowId) = AssistantBundles.bundleToExpectedWindow(bundle)
    if (windowId < 0 || packageName.isNullOrBlank()) {
      throw AssistantIpcException(
        "window_unavailable",
        "截图请求缺少有效的窗口身份",
      )
    }
    return DeviceWindowIdentity(
      packageName = packageName.trim(),
      windowId = windowId,
    )
  }

  /**
   * 截图编排与原 DeviceObserverModule 一致：开始前后复核窗口身份与 revision，
   * 不通过时 recycle 丢弃；通过后 PNG 写入调用方文件描述符，助手写完即关、不落盘。
   */
  private suspend fun captureScreenshotNow(
    request: Bundle,
    output: ParcelFileDescriptor,
  ): CapturedScreenshotMetadata {
    val service = RavenCatAccessibilityCoreService.connectedInstance()
      ?: throw AssistantIpcException(
        "accessibility_disconnected",
        "设备观察无障碍服务当前未连接",
      )
    val target = request.getString(AssistantBundles.KEY_TARGET) ?: "current_window"
    if (target != "current_window" && target != "default_display") {
      throw AssistantIpcException(
        "capture_failed",
        "未知的设备观察截屏目标：$target",
      )
    }
    val expected = request.getBundle(AssistantBundles.KEY_EXPECTED_WINDOW)
      ?.let(::parseExpectedWindowIdentity)
    if (target == "current_window" && expected == null) {
      throw AssistantIpcException("window_unavailable", "截图请求缺少已经过隐私校验的窗口身份")
    }

    val captureStarted = service.snapshotCurrentWindowWithRevision()
    if (expected != null) {
      DeviceScreenshotWindowFence.assertCaptureStart(expected, captureStarted)
    }
    val captureWindowState = captureStarted.windowState ?: DeviceWindowState.unknown()
    val raw = service.captureScreenshot(target, captureWindowState)
    val accepted = if (expected == null) {
      raw
    } else {
      DeviceScreenshotWindowFence.acceptCaptured(
        expected = expected,
        started = captureStarted,
        completed = service.snapshotCurrentWindowWithRevision(),
        captured = raw,
        discard = { rejected -> rejected.first.bitmap.recycle() },
      )
    }

    // PNG 编码离开主线程；即使切换线程前已取消，也由本次请求回收 Bitmap。
    val metadata = CapturedScreenshotMetadata(
      width = accepted.first.bitmap.width,
      height = accepted.first.bitmap.height,
      capturedAtEpochMs = accepted.first.capturedAtEpochMs,
      packageName = captureWindowState.packageName,
      windowId = captureWindowState.windowId,
      source = accepted.second,
    )
    try {
      withContext(Dispatchers.IO) {
        AssistantScreenshotWriter.write(accepted.first, output)
      }
    } finally {
      accepted.first.bitmap.recycle()
    }
    return metadata
  }

  // ---- Binder 实现 ----

  private val binder = object : IAccessibilityAssistant.Stub() {
    override fun handshake(contractVersion: Int, clientPackageName: String?): Bundle {
      requireAuthorizedCaller()
      val info = packageManager.getPackageInfo(
        packageName,
        PackageManager.PackageInfoFlags.of(0L),
      )
      return AssistantBundles.handshakeBundle(
        packageName,
        info.versionName.orEmpty(),
        info.longVersionCode,
        isAccessibilityServiceEnabled(),
        RavenCatAccessibilityCoreService.isConnected(),
      )
    }

    override fun attachClientProcess(processToken: IBinder) {
      val callingUid = requireAuthorizedCaller()
      val death = IBinder.DeathRecipient {
        // 同 UID 的主应用重启后，迟到的死亡回调不能取消新进程的预约。
        closeClientProcess(callingUid, processToken)
      }
      synchronized(reservations) {
        processToken.linkToDeath(death, 0)
        clientProcesses[callingUid]?.let { closeClientProcess(callingUid, it.token) }
        clientProcesses[callingUid] = ClientProcess(processToken, death)
      }
    }

    override fun detachClientProcess(processToken: IBinder) {
      closeClientProcess(requireAuthorizedCaller(), processToken)
    }

    override fun getCurrentWindowFact(): Bundle {
      requireAuthorizedCaller()
      return AssistantBundles.currentWindowFactBundle(
        DeviceWindowObservationSource.isConnected(),
        DeviceWindowObservationSource.currentFact(),
      )
    }

    override fun subscribeWindowFacts(callback: IWindowFactCallback) {
      requireAuthorizedCaller()
      // 注册和首帧与无障碍事件同线程，连接状态和窗口快照属于同一时刻。
      scope.launch {
        if (!windowFactCallbacks.register(callback)) return@launch
        val connection = DeviceWindowObservationSource.currentConnection()
        try {
          callback.onConnectionState(connection.connected, connection.changedAtEpochMs)
          DeviceWindowObservationSource.currentFact()?.let {
            callback.onWindowFact(AssistantBundles.windowFactToBundle(it))
          }
        } catch (ignored: DeadObjectException) {
          windowFactCallbacks.unregister(callback)
        }
      }
    }

    override fun unsubscribeWindowFacts(callback: IWindowFactCallback) {
      requireAuthorizedCaller()
      scope.launch { windowFactCallbacks.unregister(callback) }
    }

    override fun readSemanticSnapshot(
      expectedWindow: Bundle,
      callback: ISemanticSnapshotCallback,
    ) {
      requireAuthorizedCaller()
      scope.launch {
        val result = try {
          val snapshot = readSemanticSnapshotNow(expectedWindow)
          Bundle().apply {
            putBundle(
              AssistantBundles.KEY_SNAPSHOT,
              AssistantBundles.mapToBundle(snapshot.toMap()),
            )
          }
        } catch (error: AssistantIpcException) {
          AssistantBundles.errorBundle(error.code, error.message.orEmpty())
        } catch (error: Exception) {
          AssistantBundles.errorBundle(
            "semantic_read_failed",
            error.message ?: "Android 无障碍语义树读取失败",
          )
        }
        try {
          callback.onSemanticSnapshotResult(result)
        } catch (ignored: DeadObjectException) {
          // 客户端已死，一次性结果直接丢弃。
        }
      }
    }

    override fun captureScreenshot(
      request: Bundle,
      output: ParcelFileDescriptor,
      callback: IScreenshotCallback,
    ) {
      requireAuthorizedCaller()
      scope.launch {
        val result = try {
          val metadata = captureScreenshotNow(request, output)
          Bundle().apply {
            putBundle(
              AssistantBundles.KEY_SCREENSHOT,
              AssistantBundles.mapToBundle(metadata.toMap()),
            )
          }
        } catch (error: AssistantIpcException) {
          AssistantBundles.errorBundle(error.code, error.message.orEmpty())
        } catch (error: Exception) {
          AssistantBundles.errorBundle(
            "capture_failed",
            error.message ?: "Android 无障碍截屏失败",
          )
        }
        try {
          callback.onScreenshotResult(result)
        } catch (ignored: DeadObjectException) {
          // 客户端已死，一次性结果直接丢弃。
        }
      }.invokeOnCompletion { output.close() }
    }

    override fun beginXiaohongshuStep(): Bundle {
      val callingUid = requireAuthorizedCaller()
      return try {
        val reservationId = synchronized(reservations) {
          check(clientProcesses.containsKey(callingUid)) { "客户端连接已结束" }
          XiaohongshuNoteAutomation.begin().also { reservations[callingUid] = it }
        }
        Bundle().apply {
          putString(AssistantBundles.KEY_RESERVATION_ID, reservationId)
        }
      } catch (error: IllegalStateException) {
        AssistantBundles.errorBundle(
          "step_busy",
          error.message ?: "另一条小红书步骤正在执行",
        )
      }
    }

    override fun cancelXiaohongshuStep(reservationId: String?) {
      val callingUid = requireAuthorizedCaller()
      reservationId ?: return
      // 只有预约所属的 uid 可以取消；他人预约的取消请求静默忽略。
      val owned = synchronized(reservations) {
        if (reservations[callingUid] == reservationId) {
          reservations.remove(callingUid)
          true
        } else {
          false
        }
      }
      if (owned) {
        XiaohongshuNoteAutomation.cancel(reservationId)
      }
    }

    override fun executeXiaohongshuStep(
      reservationId: String?,
      actor: String?,
      command: Bundle,
      callback: IXiaohongshuStepCallback,
    ) {
      val callingUid = requireAuthorizedCaller()
      scope.launch {
        val owned = reservationId != null &&
          synchronized(reservations) { reservations[callingUid] == reservationId }
        if (!owned || actor.isNullOrBlank()) {
          deliverStepResult(
            callback,
            AssistantBundles.errorBundle("step_unavailable", "小红书执行预约不属于当前调用方"),
          )
          return@launch
        }
        try {
          val result = XiaohongshuNoteAutomation.execute(
            applicationContext,
            reservationId,
            actor,
            AssistantBundles.bundleToMap(command),
          )
          deliverStepResult(callback, AssistantBundles.mapToBundle(result))
        } catch (error: IllegalStateException) {
          deliverStepResult(callback, AssistantBundles.errorBundle("step_unavailable", error.message.orEmpty()))
        } finally {
          // 执行结束（含失败与回执丢失）即释放 uid 的预约记录；
          // publish 回执丢失时的 publish_outcome_unknown 语义由 execute 的结果保留。
          synchronized(reservations) {
            if (reservations[callingUid] == reservationId) {
              reservations.remove(callingUid)
            }
          }
        }
      }
    }

    private fun deliverStepResult(callback: IXiaohongshuStepCallback, result: Bundle) {
      try {
        callback.onStepResult(result)
      } catch (ignored: DeadObjectException) {
        // 客户端已死；其预约由 attachClientProcess 的 token 死亡回调取消。
      }
    }
  }
}
