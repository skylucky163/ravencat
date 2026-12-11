package com.skylucky.kimiphone.accessibility.core.service

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.AccessibilityServiceInfo
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.os.Build
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import com.skylucky.kimiphone.accessibility.core.screenshot.CapturedScreenshotBitmap
import com.skylucky.kimiphone.accessibility.core.semantic.DeviceSemanticSnapshot
import com.skylucky.kimiphone.accessibility.core.semantic.DeviceSemanticSnapshotReader
import com.skylucky.kimiphone.accessibility.core.semantic.DeviceSemanticWindowFence
import com.skylucky.kimiphone.accessibility.core.window.DeviceAccessibilityWindowFact
import com.skylucky.kimiphone.accessibility.core.window.DeviceForegroundWindowResolver
import com.skylucky.kimiphone.accessibility.core.window.DeviceObserverConnectionState
import com.skylucky.kimiphone.accessibility.core.window.DeviceWindowIdentity
import com.skylucky.kimiphone.accessibility.core.window.DeviceWindowObservationSource
import com.skylucky.kimiphone.accessibility.core.window.DeviceWindowObservationTracker
import com.skylucky.kimiphone.accessibility.core.window.DeviceWindowRevisionSnapshot
import com.skylucky.kimiphone.accessibility.core.window.DeviceWindowState
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/**
 * RavenCat 无障碍服务的共享实现基类：主应用内置服务与独立助手 APK 的服务
 * 都是它的薄子类，两种方式复用同一套窗口事实、语义读屏与截屏逻辑。
 *
 * 事件只向 [DeviceWindowObservationSource] publish，不感知订阅者数量；
 * 主应用侧的连接诊断（DeviceObserverConnectionStore）由主应用子类自己维护，不进 core。
 *
 * 截图/语义错误统一抛 [AssistantIpcException]，code 与消息文案与主应用原版
 * DeviceScreenshotException / DeviceSemanticReadException 完全一致。
 */
abstract class RavenCatAccessibilityCoreService : AccessibilityService() {
  private val windowObservationTracker = DeviceWindowObservationTracker { state ->
    publishWindowState(state)
  }

  override fun onServiceConnected() {
    super.onServiceConnected()
    connectedService = this
    val connectedAtEpochMs = System.currentTimeMillis()
    DeviceWindowObservationSource.publishConnectionState(
      DeviceObserverConnectionState(
        connected = true,
        changedAtEpochMs = connectedAtEpochMs,
      ),
    )
    snapshotCurrentWindow()?.let(windowObservationTracker::publishIfChanged)
  }

  override fun onAccessibilityEvent(event: AccessibilityEvent) {
    // 内容/文本事件让 Android 更新节点缓存；前台事实仍只由窗口事件推进，不广播输入内容。
    if (
      event.eventType != AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED &&
      event.eventType != AccessibilityEvent.TYPE_WINDOWS_CHANGED
    ) {
      return
    }
    windowObservationTracker.observeRawWindowEvent(::resolveCurrentForegroundWindow)
  }

  override fun onInterrupt() {
    // Android 暂停反馈时不代表服务已经解绑，连接状态保持不变。
  }

  override fun onUnbind(intent: Intent?): Boolean {
    markDisconnected()
    return super.onUnbind(intent)
  }

  override fun onDestroy() {
    markDisconnected()
    super.onDestroy()
  }

  fun snapshotCurrentWindow(): DeviceWindowState? {
    return resolveCurrentForegroundWindow()
  }

  fun snapshotCurrentWindowWithRevision(): DeviceWindowRevisionSnapshot {
    return DeviceWindowRevisionSnapshot(
      windowState = snapshotCurrentWindow(),
      revision = windowObservationTracker.revision,
    )
  }

  fun canRetrieveWindowContent(): Boolean {
    return serviceInfo.capabilities and
      AccessibilityServiceInfo.CAPABILITY_CAN_RETRIEVE_WINDOW_CONTENT != 0
  }

  fun canTakeScreenshot(): Boolean {
    return serviceInfo.capabilities and
      AccessibilityServiceInfo.CAPABILITY_CAN_TAKE_SCREENSHOT != 0
  }

  fun readSemanticSnapshot(expected: DeviceWindowIdentity): DeviceSemanticSnapshot {
    if (!canRetrieveWindowContent()) {
      throw AssistantIpcException(
        "semantic_read_failed",
        "Android 无障碍服务没有窗口内容读取能力",
      )
    }

    DeviceSemanticWindowFence.assertReadStart(expected, snapshotCurrentWindow())
    val root = findExpectedWindowRoot(expected)
    return try {
      DeviceSemanticSnapshotReader.read(expected, root)
    } catch (error: Exception) {
      if (error is AssistantIpcException) throw error
      throw AssistantIpcException(
        "semantic_read_failed",
        "Android 无障碍语义树读取失败",
        error,
      )
    }
  }

  /** 动作诊断只借用同一前台事实，不在 App 适配器中另猜当前窗口。 */
  fun observeActionWindow(): DeviceWindowState = snapshotCurrentWindow() ?: DeviceWindowState.unknown()

  /** 动作消费方每次派发前现场绑定目标窗口，不把只读快照当成可长期使用的节点句柄。 */
  fun requireActionRoot(packageName: String): AccessibilityNodeInfo {
    val state = snapshotCurrentWindow()
    val windowId = state?.windowId
    check(state != null && state.detectionReliable && state.packageName == packageName && windowId != null) {
      "目标应用已离开前台或窗口不可可靠识别"
    }
    return findExpectedWindowRoot(DeviceWindowIdentity(packageName, windowId))
  }

  suspend fun captureScreenshot(
    target: String,
    windowState: DeviceWindowState,
  ): Pair<CapturedScreenshotBitmap, String> {
    if (!canTakeScreenshot()) {
      throw AssistantIpcException(
        "screenshot_capability_missing",
        "Android 无障碍服务没有截屏能力",
      )
    }

    // Launcher 的应用窗口本身通常是透明 Surface，壁纸由系统在它下面单独合成。
    // 若仍调用 takeScreenshotOfWindow，只会得到“图标 + 透明底”；主屏必须截默认显示器
    // 才能得到用户实际看到的壁纸与图标合成结果。
    val effectiveTarget = if (
      target == "current_window" && isDefaultHomePackage(windowState.packageName)
    ) {
      "default_display"
    } else {
      target
    }

    return suspendCancellableCoroutine { continuation ->
      val callback = object : TakeScreenshotCallback {
        override fun onSuccess(screenshot: ScreenshotResult) {
          val hardwareBuffer = screenshot.hardwareBuffer
          try {
            val hardwareBitmap = Bitmap.wrapHardwareBuffer(
              hardwareBuffer,
              screenshot.colorSpace,
            )
            val softwareBitmap = hardwareBitmap
              ?.copy(Bitmap.Config.ARGB_8888, false)
              ?: throw AssistantIpcException(
                "capture_failed",
                "Android 截屏结果无法转换为图片",
              )
            hardwareBitmap.recycle()

            if (continuation.isActive) {
              continuation.resume(
                CapturedScreenshotBitmap(
                  bitmap = softwareBitmap,
                  capturedAtEpochMs = System.currentTimeMillis(),
                ) to resolveScreenshotSource(effectiveTarget),
                onCancellation = { _, result, _ -> result.first.bitmap.recycle() },
              )
            } else {
              softwareBitmap.recycle()
            }
          } catch (error: Exception) {
            if (continuation.isActive) {
              continuation.resumeWithException(
                if (error is AssistantIpcException) {
                  error
                } else {
                  AssistantIpcException(
                    "capture_failed",
                    "Android 截屏结果处理失败",
                    error,
                  )
                },
              )
            }
          } finally {
            hardwareBuffer.close()
          }
        }

        override fun onFailure(errorCode: Int) {
          if (continuation.isActive) {
            continuation.resumeWithException(mapScreenshotFailure(errorCode))
          }
        }
      }

      try {
        if (
          effectiveTarget == "current_window" &&
          Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE
        ) {
          val windowId = windowState.windowId
            ?: throw AssistantIpcException(
              "invalid_window",
              "当前无障碍窗口缺少有效 window id",
            )
          takeScreenshotOfWindow(windowId, mainExecutor, callback)
        } else {
          takeScreenshot(DEFAULT_DISPLAY_ID, mainExecutor, callback)
        }
      } catch (error: Exception) {
        if (continuation.isActive) {
          continuation.resumeWithException(
            if (error is AssistantIpcException) {
              error
            } else {
              AssistantIpcException(
                "capture_failed",
                "无法启动 Android 无障碍截屏",
                error,
              )
            },
          )
        }
      }
    }
  }

  private fun resolveCurrentForegroundWindow(): DeviceWindowState {
    return DeviceForegroundWindowResolver.resolve(
      windows = windows,
      checkedAtEpochMs = System.currentTimeMillis(),
      readWindowFact = { window -> window.toDeviceWindowFact() },
      readPackageName = { window -> window.root?.packageName?.toString() },
      readTitle = { window -> window.title?.toString() },
    )
  }

  private fun findExpectedWindowRoot(expected: DeviceWindowIdentity): AccessibilityNodeInfo {
    val expectedPackage = expected.packageName?.trim()?.lowercase()
      ?: throw AssistantIpcException(
        "window_unavailable",
        "语义读取请求缺少窗口包名",
      )
    val window = windows.firstOrNull { candidate ->
      candidate.id == expected.windowId && candidate.type == AccessibilityWindowInfo.TYPE_APPLICATION
    } ?: throw AssistantIpcException(
      "window_unavailable",
      "当前无障碍窗口没有可读取的语义根节点",
    )
    val root = window.root ?: throw AssistantIpcException(
      "window_unavailable",
      "当前无障碍窗口没有可读取的语义根节点",
    )
    val actualPackage = root.packageName?.toString()?.trim()?.lowercase()
    if (actualPackage != expectedPackage) {
      throw AssistantIpcException(
        "window_changed",
        "语义树不属于已经通过隐私校验的窗口",
      )
    }
    return root
  }

  private fun AccessibilityWindowInfo.toDeviceWindowFact(): DeviceAccessibilityWindowFact {
    return DeviceAccessibilityWindowFact(
      windowId = id,
      type = type,
      active = isActive,
      focused = isFocused,
    )
  }

  private fun isDefaultHomePackage(packageName: String?): Boolean {
    if (packageName.isNullOrBlank()) {
      return false
    }

    val homeIntent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)
    val homeActivity = packageManager.resolveActivity(
      homeIntent,
      PackageManager.ResolveInfoFlags.of(PackageManager.MATCH_DEFAULT_ONLY.toLong()),
    )?.activityInfo
    return homeActivity?.packageName == packageName
  }

  private fun publishWindowState(state: DeviceWindowState) {
    DeviceWindowObservationSource.publishWindowState(state)
  }

  private fun markDisconnected() {
    if (connectedService !== this) {
      return
    }

    val disconnectedAtEpochMs = System.currentTimeMillis()
    connectedService = null
    com.skylucky.kimiphone.accessibility.core.xhs.XiaohongshuNoteAutomation.cancelActiveRun()
    DeviceWindowObservationSource.publishConnectionState(
      DeviceObserverConnectionState(
        connected = false,
        changedAtEpochMs = disconnectedAtEpochMs,
      ),
    )
  }

  private fun resolveScreenshotSource(target: String): String {
    return if (
      target == "current_window" &&
      Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE
    ) {
      "accessibility_window"
    } else {
      "accessibility_display"
    }
  }

  private fun mapScreenshotFailure(errorCode: Int): AssistantIpcException {
    return when (errorCode) {
      ERROR_TAKE_SCREENSHOT_NO_ACCESSIBILITY_ACCESS -> AssistantIpcException(
        "accessibility_disconnected",
        "Android 已撤销无障碍截屏访问",
      )
      ERROR_TAKE_SCREENSHOT_INTERVAL_TIME_SHORT -> AssistantIpcException(
        "capture_interval_too_short",
        "两次设备观察截屏间隔过短",
      )
      ERROR_TAKE_SCREENSHOT_INVALID_DISPLAY -> AssistantIpcException(
        "invalid_display",
        "Android 默认显示器不可用于截屏",
      )
      ERROR_TAKE_SCREENSHOT_INVALID_WINDOW -> AssistantIpcException(
        "invalid_window",
        "当前 Android 窗口不可用于截屏",
      )
      ERROR_TAKE_SCREENSHOT_SECURE_WINDOW -> AssistantIpcException(
        "secure_window",
        "当前窗口受 Android 安全标记保护",
      )
      else -> AssistantIpcException(
        "capture_failed",
        "Android 无障碍截屏失败，错误码：$errorCode",
      )
    }
  }

  companion object {
    private const val DEFAULT_DISPLAY_ID = 0

    @Volatile
    private var connectedService: RavenCatAccessibilityCoreService? = null

    fun isConnected(): Boolean = connectedService != null

    fun canRetrieveWindowContent(): Boolean {
      return connectedService?.canRetrieveWindowContent() == true
    }

    fun canTakeScreenshot(): Boolean {
      return connectedService?.canTakeScreenshot() == true
    }

    fun connectedInstance(): RavenCatAccessibilityCoreService? {
      return connectedService
    }

    /** 只供动作执行借用服务能力；不创建第二个无障碍服务或执行宿主。 */
    fun requireActionService(): RavenCatAccessibilityCoreService =
      checkNotNull(connectedService) { "无障碍服务未连接" }

    /**
     * 现场读取当前窗口快照；服务未连接时返回 unknown，不产生事件。
     * 主应用子类委托本方法后自行追加连接诊断写入，core 不感知诊断存储。
     */
    fun currentWindowState(context: Context): DeviceWindowState {
      return connectedService?.snapshotCurrentWindow() ?: DeviceWindowState.unknown()
    }
  }
}
