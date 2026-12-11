package expo.modules.deviceobserver

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.Settings
import com.skylucky.kimiphone.accessibility.contract.AssistantContract
import com.skylucky.kimiphone.accessibility.core.screenshot.DeviceScreenshotWindowFence
import com.skylucky.kimiphone.accessibility.core.service.AssistantIpcException
import com.skylucky.kimiphone.accessibility.core.service.RavenCatAccessibilityCoreService
import com.skylucky.kimiphone.accessibility.core.window.DeviceWindowIdentity
import com.skylucky.kimiphone.accessibility.core.window.DeviceWindowState as CoreWindowState
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext

private class OpenAccessibilitySettingsException(cause: Exception) :
  CodedException("无法打开 Android 无障碍设置", cause)

/**
 * Expo 模块桥只暴露设备观察技术状态，不参与 RavenCat 业务决策。
 *
 * 无障碍能力双路：内置服务（默认，进程内经 assistant-core）与独立助手
 * （跨进程，经 [AccessibilityAssistantClient]），由 [AccessibilityProviderRouter]
 * 按用户选择路由；应用列表、定位、电量、用量统计、剪贴板读取、OCR 与
 * 截图缓存仍在主进程本地完成。
 */
class DeviceObserverModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("KimiPhoneDeviceObserver")

    Events("onAssistantDownloadProgress")

    OnCreate {
      // 软锁订阅必须在没有 RN 页面时也能工作：模块加载即让当前 Provider 的
      // 事实流就位（内置桥接或助手 IPC 订阅）。
      val context = appContext.reactContext ?: return@OnCreate
      AccessibilityProviderRouter.ensureFacts(context)
    }

    // 读取当前安装包的事实，避免 Metro 配置或云端构建编号与手机实际版本不一致。
    Function("getInstalledApplicationInfo") {
      val context = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      val manager = context.packageManager
      val info = manager.getPackageInfo(context.packageName, PackageManager.PackageInfoFlags.of(0L))
      mapOf(
        "name" to context.applicationInfo.loadLabel(manager).toString(),
        "version" to requireNotNull(info.versionName) { "安装包缺少版本名称" },
        "buildNumber" to info.longVersionCode.toString(),
      )
    }

    AsyncFunction("openAccessibilitySettings") {
      val activity = appContext.throwingActivity
      val accessibilityIntent = Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)
      val appDetailsIntent = Intent(
        Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
        Uri.parse("package:${activity.packageName}"),
      )

      try {
        activity.startActivity(accessibilityIntent)
      } catch (accessibilityError: Exception) {
        try {
          activity.startActivity(appDetailsIntent)
        } catch (appDetailsError: Exception) {
          throw OpenAccessibilitySettingsException(appDetailsError)
        }
      }
      null
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("getConnectionState") {
      val context = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      getConnectionState(context)
    }

    /** 双路安装/签名/版本/授权/连接事实，权限页据此渲染两个选项。 */
    AsyncFunction("getAccessibilityAssistantState") Coroutine { ->
      val context = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      assistantState(context)
    }

    /** 用户显式切换无障碍能力来源；返回切换后的完整状态。 */
    AsyncFunction("setAccessibilityProvider") Coroutine { providerKey: String ->
      val context = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      AccessibilityProviderRouter.switch(context, AccessibilityProvider.fromKey(providerKey))
      assistantState(context)
    }

    /** 从 Gitee 发行附件下载配套助手并校验；进度经事件推送，失败即删除半成品。 */
    AsyncFunction("downloadAssistantApk") Coroutine { ->
      val context = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      AccessibilityAssistantInstaller(context).downloadVerifiedApk { received, total ->
        sendEvent(
          "onAssistantDownloadProgress",
          mapOf("receivedBytes" to received, "totalBytes" to total),
        )
      }
      null
    }

    /** 打开系统安装确认页；安装事实由回到应用后重新读取状态确认。 */
    AsyncFunction("installDownloadedAssistantApk") {
      val context = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      val installer = AccessibilityAssistantInstaller(context)
      val file = installer.downloadedFile()
      if (!file.exists()) {
        throw AssistantDownloadException("download_missing", "请先下载无障碍助手安装包")
      }
      appContext.throwingActivity.startActivity(installer.createInstallIntent(file))
      null
    }.runOnQueue(Queues.MAIN)

    /** 仅打开本构建配套助手的系统卸载确认。 */
    AsyncFunction("openAssistantUninstall") {
      val activity = appContext.throwingActivity
      val helperPackage = AssistantContract.helperPackageForClient(activity.packageName)
      activity.startActivity(Intent(Intent.ACTION_DELETE, Uri.fromParts("package", helperPackage, null)))
      null
    }.runOnQueue(Queues.MAIN)

    /** 放弃安装或安装完成后清理下载缓存。 */
    AsyncFunction("discardAssistantDownload") Coroutine { ->
      val context = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      AccessibilityAssistantInstaller(context).cleanup()
      null
    }

    AsyncFunction("getCurrentWindowState") {
      DeviceWindowObservationSource.currentWindowState().toMap()
    }

    AsyncFunction("getInstalledLaunchableApps") {
      val context = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      InstalledLaunchableAppQuery(context).query()
    }.runOnQueue(Queues.DEFAULT)

    AsyncFunction("getBatterySnapshot") {
      val context = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      DeviceBatteryQuery(context).read()
    }.runOnQueue(Queues.DEFAULT)

    AsyncFunction("readClipboardText") {
      DeviceClipboardQuery.read(appContext.currentActivity)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("getLocationAccessState") {
      val context = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      DeviceLocationQuery(context).accessState()
    }

    AsyncFunction("getCurrentLocation") Coroutine { ->
      val context = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      DeviceLocationQuery(context).read()
    }

    AsyncFunction("openLocationSettings") {
      appContext.throwingActivity.startActivity(Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS))
      null
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("isUsageAccessGranted") {
      val context = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      AppUsageQuery(context).isAccessGranted()
    }

    AsyncFunction("openUsageAccessSettings") {
      appContext.throwingActivity.startActivity(Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS))
      null
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("queryAppUsage") { beginTime: Double, endTime: Double ->
      val context = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      AppUsageQuery(context).query(beginTime.toLong(), endTime.toLong())
    }.runOnQueue(Queues.DEFAULT)

    AsyncFunction("clearInstalledAppIconCache") {
      val context = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      InstalledLaunchableAppQuery(context).clearIconCache()
      null
    }.runOnQueue(Queues.DEFAULT)

    AsyncFunction("captureScreenshot") Coroutine { payload: Map<String, Any?> ->
      val context = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      val requestId = (payload["requestId"] as? String)?.trim().orEmpty()
      if (requestId.isEmpty()) {
        throw DeviceScreenshotException(
          "capture_failed",
          "设备观察截屏 requestId 不能为空",
        )
      }
      val target = payload["target"] as? String ?: "current_window"
      if (target != "current_window" && target != "default_display") {
        throw DeviceScreenshotException(
          "capture_failed",
          "未知的设备观察截屏目标：$target",
        )
      }
      val expectedWindow = if (target == "current_window") {
        parseExpectedWindowIdentity(payload["expectedWindow"])
      } else {
        null
      }

      try {
        AccessibilityProviderRouter.observe(context) { provider ->
          when (provider) {
            AccessibilityProvider.BUILTIN -> captureBuiltinScreenshot(context, requestId, target, expectedWindow)
            AccessibilityProvider.ASSISTANT -> captureAssistantScreenshot(context, requestId, target, expectedWindow)
          }
        }
      } catch (error: CancellationException) {
        throw DeviceScreenshotException("accessibility_disconnected", "截屏请求已取消", error)
      }
    }

    AsyncFunction("readSemanticSnapshot") Coroutine { payload: Map<String, Any?> ->
      val context = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      val expectedWindow = parseExpectedSemanticWindowIdentity(payload["expectedWindow"])
      try {
        AccessibilityProviderRouter.observe(context) { provider ->
          when (provider) {
            AccessibilityProvider.BUILTIN -> readBuiltinSemanticSnapshot(context, expectedWindow)
            AccessibilityProvider.ASSISTANT -> readAssistantSemanticSnapshot(context, expectedWindow)
          }
        }
      } catch (error: CancellationException) {
        throw DeviceSemanticReadException("accessibility_disconnected", "语义读取请求已取消", error)
      }
    }

    /**
     * 只接受已经冻结的设备观察截图；OCR 不参与截图、窗口识别或受保护应用策略。
     */
    AsyncFunction("recognizeScreenshotText") Coroutine { uri: String ->
      val context = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      withContext(Dispatchers.IO) {
        ManagedScreenshotTextRecognizer(context).recognize(uri).toMap()
      }
    }

    AsyncFunction("deleteScreenshot") Coroutine { uri: String ->
      val context = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      withContext(Dispatchers.IO) {
        AccessibilityScreenshotWriter(context).delete(uri)
      }
      null
    }

    /**
     * 恢复出厂：清空连接诊断与最近窗口信息，不关闭无障碍权限。
     */
    AsyncFunction("clearDeviceObserverDataForFactoryReset") Coroutine { ->
      val context = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      withContext(Dispatchers.IO) {
        DeviceObserverConnectionStore.clearAllForFactoryReset(context)
        ManagedScreenshotFile.directory(context).deleteRecursively()
        InstalledLaunchableAppQuery(context).clearIconCache()
      }
      AccessibilityAssistantInstaller(context).cleanup()
      null
    }
  }

  // ---- 内置 Provider：进程内复用 assistant-core 的同一套实现 ----

  private fun builtinAccessibilityComponent(context: Context): ComponentName {
    return ComponentName(context, DeviceObserverAccessibilityService::class.java)
  }

  private suspend fun captureBuiltinScreenshot(
    context: Context,
    requestId: String,
    target: String,
    expectedWindow: DeviceWindowIdentity?,
  ): Map<String, Any?> {
    val client = AccessibilityAssistantClient.get(context)
    if (!client.isAccessibilityComponentEnabled(builtinAccessibilityComponent(context))) {
      throw DeviceScreenshotException(
        "accessibility_disabled",
        "请先在 Android 设置中启用 RavenCat 设备观察",
      )
    }
    val service = RavenCatAccessibilityCoreService.connectedInstance()
      ?: throw DeviceScreenshotException(
        "accessibility_disconnected",
        "设备观察无障碍服务当前未连接",
      )

    var pendingBitmap: android.graphics.Bitmap? = null
    var written: DeviceScreenshot? = null
    val writer = AccessibilityScreenshotWriter(context)
    try {
      val (captured, source, windowState) = withContext(Dispatchers.Main) {
        val captureStarted = service.snapshotCurrentWindowWithRevision()
        if (expectedWindow != null) {
          DeviceScreenshotWindowFence.assertCaptureStart(expectedWindow, captureStarted)
        }
        val captureWindowState = captureStarted.windowState ?: CoreWindowState.unknown()
        val result = service.captureScreenshot(target, captureWindowState)
        if (expectedWindow == null) {
          pendingBitmap = result.first.bitmap
          return@withContext Triple(result.first, result.second, captureWindowState)
        }
        val accepted = DeviceScreenshotWindowFence.acceptCaptured(
          expected = expectedWindow,
          started = captureStarted,
          completed = service.snapshotCurrentWindowWithRevision(),
          captured = result,
          discard = { rejected -> rejected.first.bitmap.recycle() },
        )
        pendingBitmap = accepted.first.bitmap
        Triple(accepted.first, accepted.second, captureWindowState)
      }
      withContext(Dispatchers.IO) {
        pendingBitmap = null // 写入器接管 Bitmap，并在写完或失败后回收。
        written = writer.write(
          requestId = requestId,
          captured = captured,
          packageName = windowState.packageName,
          windowId = windowState.windowId,
          source = source,
        )
      }
      kotlin.coroutines.coroutineContext.ensureActive()
      return checkNotNull(written).toMap()
    } catch (error: CancellationException) {
      written?.let { withContext(NonCancellable + Dispatchers.IO) { writer.delete(it.uri) } }
      throw error
    } catch (error: Exception) {
      throw error.asScreenshotException()
    } finally {
      pendingBitmap?.recycle()
    }
  }

  private suspend fun readBuiltinSemanticSnapshot(
    context: Context,
    expectedWindow: DeviceWindowIdentity,
  ): Map<String, Any?> {
    val client = AccessibilityAssistantClient.get(context)
    if (!client.isAccessibilityComponentEnabled(builtinAccessibilityComponent(context))) {
      throw DeviceSemanticReadException(
        "accessibility_disabled",
        "请先在 Android 设置中启用 RavenCat 设备观察",
      )
    }
    val service = RavenCatAccessibilityCoreService.connectedInstance()
      ?: throw DeviceSemanticReadException(
        "accessibility_disconnected",
        "设备观察无障碍服务当前未连接",
      )
    return try {
      withContext(Dispatchers.Main) {
        service.readSemanticSnapshot(expectedWindow).toMap()
      }
    } catch (error: Exception) {
      throw error.asSemanticException()
    }
  }

  // ---- 助手 Provider：跨进程转发，窗口前后复核在助手进程内完成 ----

  /** 系统授权与助手连接是两个不同事实；能力调用前两者都必须成立。 */
  private fun requireAssistantReady(
    client: AccessibilityAssistantClient,
    disabled: () -> CodedException,
    disconnected: () -> CodedException,
  ) {
    if (!client.isAssistantAuthorized()) {
      throw disabled()
    }
    if (!client.isAssistantConnected()) {
      throw disconnected()
    }
  }

  private suspend fun captureAssistantScreenshot(
    context: Context,
    requestId: String,
    target: String,
    expectedWindow: DeviceWindowIdentity?,
  ): Map<String, Any?> {
    val client = AccessibilityAssistantClient.get(context)
    requireAssistantReady(
      client = client,
      disabled = {
        DeviceScreenshotException(
          "accessibility_disabled",
          "请先在 Android 设置中启用 RavenCat 无障碍助手",
        )
      },
      disconnected = {
        DeviceScreenshotException(
          "accessibility_disconnected",
          "无障碍助手的无障碍服务当前未连接",
        )
      },
    )

    // 窗口身份与 revision 的前后复核、API 33/34+ 分支与 Launcher 主屏
    // 处理都在助手进程内完成；主应用只提供私有缓存文件并收尾。
    val writer = AccessibilityScreenshotWriter(context)
    val prepared = writer.prepareCapture(requestId)
    try {
      val metadata = client.captureScreenshot(target, expectedWindow, prepared.output)
      kotlin.coroutines.coroutineContext.ensureActive()
      val screenshot = writer.commitCapture(prepared, metadata)
      try {
        kotlin.coroutines.coroutineContext.ensureActive()
        return screenshot.toMap()
      } catch (error: CancellationException) {
        writer.delete(screenshot.uri)
        throw error
      }
    } catch (error: Exception) {
      writer.abortCapture(prepared)
      if (error is CancellationException) throw error
      throw error.asScreenshotException()
    }
  }

  private suspend fun readAssistantSemanticSnapshot(
    context: Context,
    expectedWindow: DeviceWindowIdentity,
  ): Map<String, Any?> {
    val client = AccessibilityAssistantClient.get(context)
    requireAssistantReady(
      client = client,
      disabled = {
        DeviceSemanticReadException(
          "accessibility_disabled",
          "请先在 Android 设置中启用 RavenCat 无障碍助手",
        )
      },
      disconnected = {
        DeviceSemanticReadException(
          "accessibility_disconnected",
          "无障碍助手的无障碍服务当前未连接",
        )
      },
    )
    return try {
      client.readSemanticSnapshot(expectedWindow)
    } catch (error: Exception) {
      throw error.asSemanticException()
    }
  }

  // ---- 状态聚合 ----

  private suspend fun assistantState(context: Context): Map<String, Any?> {
    val client = AccessibilityAssistantClient.get(context)
    val installation = client.installationStatus()
    val handshake = if (installation.installed && installation.signatureMatch) client.probe() else null
    return mapOf(
      "provider" to AccessibilityProviderRouter.current(context).key,
      "builtin" to mapOf(
        "enabled" to client.isAccessibilityComponentEnabled(
          builtinAccessibilityComponent(context),
        ),
        "connected" to RavenCatAccessibilityCoreService.isConnected(),
      ),
      "assistant" to mapOf(
        "installed" to installation.installed,
        "signatureMatch" to installation.signatureMatch,
        "versionName" to installation.versionName,
        "versionCode" to installation.versionCode,
        "expectedContractVersion" to AssistantContract.VERSION,
        "contractVersion" to handshake?.contractVersion,
        "contractCompatible" to (handshake?.contractVersion == AssistantContract.VERSION),
        "accessibilityEnabled" to client.isAssistantAuthorized(),
        "accessibilityConnected" to (handshake?.accessibilityConnected == true),
      ),
      "companion" to AccessibilityAssistantInstaller(context).companionInfo(),
    )
  }

  private fun parseExpectedWindowIdentity(value: Any?): DeviceWindowIdentity {
    val payload = value as? Map<*, *>
      ?: throw DeviceScreenshotException(
        "window_unavailable",
        "截图请求缺少已经过隐私校验的窗口身份",
      )
    val windowId = (payload["windowId"] as? Number)?.toInt()
      ?: throw DeviceScreenshotException(
        "window_unavailable",
        "截图请求缺少有效的窗口 ID",
      )
    return DeviceWindowIdentity(
      packageName = (payload["packageName"] as? String)?.trim()?.takeIf { it.isNotEmpty() },
      windowId = windowId,
    )
  }

  private fun parseExpectedSemanticWindowIdentity(value: Any?): DeviceWindowIdentity {
    val payload = value as? Map<*, *>
      ?: throw DeviceSemanticReadException(
        "window_unavailable",
        "语义读取请求缺少已经过隐私校验的窗口身份",
      )
    val packageName = (payload["packageName"] as? String)?.trim()?.takeIf { it.isNotEmpty() }
      ?: throw DeviceSemanticReadException(
        "window_unavailable",
        "语义读取请求缺少有效的窗口包名",
      )
    val windowId = (payload["windowId"] as? Number)?.toInt()
      ?: throw DeviceSemanticReadException(
        "window_unavailable",
        "语义读取请求缺少有效的窗口 ID",
      )
    return DeviceWindowIdentity(packageName = packageName, windowId = windowId)
  }

  private fun getConnectionState(context: Context): Map<String, Any?> {
    val client = AccessibilityAssistantClient.get(context)
    val provider = AccessibilityProviderRouter.current(context)
    val providerEnabled = when (provider) {
      AccessibilityProvider.BUILTIN ->
        client.isAccessibilityComponentEnabled(builtinAccessibilityComponent(context))
      AccessibilityProvider.ASSISTANT -> client.isAssistantAuthorized()
    }
    val providerConnected = AccessibilityProviderRouter.isSelectedServiceConnected(context)
    val installation = client.installationStatus()
    val handshake = client.currentHandshake()
    return mapOf(
      "accessibilityEnabled" to providerEnabled,
      "accessibilityConnected" to providerConnected,
      // 两项能力由无障碍服务固定配置提供；服务连上即具备。
      "canRetrieveWindowContent" to providerConnected,
      "canTakeScreenshot" to providerConnected,
      "connectedAtEpochMs" to
        DeviceObserverConnectionStore.readConnectedAtEpochMs(context),
      "lastDisconnectedAtEpochMs" to
        DeviceObserverConnectionStore.readDisconnectedAtEpochMs(context),
      "lastEventAtEpochMs" to
        DeviceObserverConnectionStore.readLastEventAtEpochMs(context),
      // 独立助手安装事实：设置页据此区分未安装、签名/版本不匹配等状态。
      "assistant" to mapOf(
        "packageName" to installation.helperPackageName,
        "installed" to installation.installed,
        "signatureMatch" to installation.signatureMatch,
        "versionName" to installation.versionName,
        "versionCode" to installation.versionCode,
        "expectedContractVersion" to AssistantContract.VERSION,
        "assistantContractVersion" to handshake?.contractVersion,
        "assistantAccessibilityEnabled" to handshake?.accessibilityEnabled,
      ),
    )
  }

  private fun Exception.asScreenshotException(): Exception {
    return when (this) {
      is DeviceScreenshotException -> this
      is AssistantIpcException ->
        DeviceScreenshotException(code, message ?: "设备观察截屏失败", this)
      is AccessibilityAssistantException ->
        DeviceScreenshotException(code, message ?: "无障碍助手暂不可用", this)
      else -> DeviceScreenshotException(
        "capture_failed",
        message ?: "设备观察截屏失败",
        this,
      )
    }
  }

  private fun Exception.asSemanticException(): Exception {
    return when (this) {
      is DeviceSemanticReadException -> this
      is AssistantIpcException ->
        DeviceSemanticReadException(code, message ?: "设备观察语义读取失败", this)
      is AccessibilityAssistantException ->
        DeviceSemanticReadException(code, message ?: "无障碍助手暂不可用", this)
      else -> DeviceSemanticReadException(
        "semantic_read_failed",
        message ?: "设备观察语义读取失败",
        this,
      )
    }
  }
}
