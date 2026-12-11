package com.skylucky.kimiphone.accessibility.contract

import android.os.Bundle

/**
 * 契约负载的唯一编解码入口。两端都只使用这里的键名与结构，
 * 新增字段必须同步契约版本或保持向后兼容，不允许各自约定隐式格式。
 *
 * 错误统一为 {"error": {"code": …, "message": …}}；code 沿用主应用既有
 * DeviceScreenshotException / DeviceSemanticReadException 的 reason 字符串，
 * 让跨进程错误在 JS 侧呈现与进程内时代完全一致。
 */
object AssistantBundles {
  const val KEY_ERROR = "error"
  const val KEY_ERROR_CODE = "code"
  const val KEY_ERROR_MESSAGE = "message"

  private const val KEY_PACKAGE_NAME = "packageName"
  private const val KEY_WINDOW_ID = "windowId"
  private const val KEY_TITLE = "title"
  private const val KEY_DETECTION_RELIABLE = "detectionReliable"
  private const val KEY_CHECKED_AT = "checkedAtEpochMs"
  private const val KEY_SOURCE = "source"
  private const val KEY_REVISION = "revision"
  private const val NULL_WINDOW_ID = -1

  // ---- 窗口事实 ----

  fun windowFactToBundle(fact: AssistantWindowFact): Bundle = Bundle().apply {
    putString(KEY_PACKAGE_NAME, fact.packageName)
    putInt(KEY_WINDOW_ID, fact.windowId ?: NULL_WINDOW_ID)
    putString(KEY_TITLE, fact.title)
    putBoolean(KEY_DETECTION_RELIABLE, fact.detectionReliable)
    putLong(KEY_CHECKED_AT, fact.checkedAtEpochMs)
    putString(KEY_SOURCE, fact.source)
    putLong(KEY_REVISION, fact.revision)
  }

  fun bundleToWindowFact(bundle: Bundle): AssistantWindowFact = AssistantWindowFact(
    packageName = bundle.getString(KEY_PACKAGE_NAME),
    windowId = bundle.getInt(KEY_WINDOW_ID, NULL_WINDOW_ID).takeIf { it != NULL_WINDOW_ID },
    title = bundle.getString(KEY_TITLE),
    detectionReliable = bundle.getBoolean(KEY_DETECTION_RELIABLE, false),
    checkedAtEpochMs = bundle.getLong(KEY_CHECKED_AT, 0L),
    source = bundle.getString(KEY_SOURCE) ?: "unknown",
    revision = bundle.getLong(KEY_REVISION, 0L),
  )

  // ---- 当前窗口快照（getCurrentWindowFact 返回） ----

  private const val KEY_CONNECTED = "connected"
  private const val KEY_WINDOW_FACT = "windowFact"

  fun currentWindowFactBundle(connected: Boolean, fact: AssistantWindowFact?): Bundle =
    Bundle().apply {
      putBoolean(KEY_CONNECTED, connected)
      fact?.let { putBundle(KEY_WINDOW_FACT, windowFactToBundle(it)) }
    }

  fun isConnected(bundle: Bundle): Boolean = bundle.getBoolean(KEY_CONNECTED, false)

  fun currentFact(bundle: Bundle): AssistantWindowFact? =
    bundle.getBundle(KEY_WINDOW_FACT)?.let(::bundleToWindowFact)

  // ---- 隐私校验过的窗口身份 ----

  fun expectedWindowToBundle(packageName: String?, windowId: Int): Bundle = Bundle().apply {
    putString(KEY_PACKAGE_NAME, packageName)
    putInt(KEY_WINDOW_ID, windowId)
  }

  fun bundleToExpectedWindow(bundle: Bundle): Pair<String?, Int> =
    bundle.getString(KEY_PACKAGE_NAME) to bundle.getInt(KEY_WINDOW_ID, NULL_WINDOW_ID)

  // ---- 握手 ----

  private const val KEY_CONTRACT_VERSION = "contractVersion"
  private const val KEY_HELPER_PACKAGE = "helperPackageName"
  private const val KEY_VERSION_NAME = "versionName"
  private const val KEY_VERSION_CODE = "versionCode"
  private const val KEY_ACCESSIBILITY_ENABLED = "accessibilityEnabled"
  private const val KEY_ACCESSIBILITY_CONNECTED = "accessibilityConnected"

  fun handshakeBundle(
    helperPackageName: String,
    versionName: String,
    versionCode: Long,
    accessibilityEnabled: Boolean,
    accessibilityConnected: Boolean,
  ): Bundle = Bundle().apply {
    putInt(KEY_CONTRACT_VERSION, AssistantContract.VERSION)
    putString(KEY_HELPER_PACKAGE, helperPackageName)
    putString(KEY_VERSION_NAME, versionName)
    putLong(KEY_VERSION_CODE, versionCode)
    putBoolean(KEY_ACCESSIBILITY_ENABLED, accessibilityEnabled)
    putBoolean(KEY_ACCESSIBILITY_CONNECTED, accessibilityConnected)
  }

  data class Handshake(
    val contractVersion: Int,
    val helperPackageName: String,
    val versionName: String,
    val versionCode: Long,
    val accessibilityEnabled: Boolean,
    val accessibilityConnected: Boolean,
  )

  fun bundleToHandshake(bundle: Bundle): Handshake = Handshake(
    contractVersion = bundle.getInt(KEY_CONTRACT_VERSION, 0),
    helperPackageName = bundle.getString(KEY_HELPER_PACKAGE).orEmpty(),
    versionName = bundle.getString(KEY_VERSION_NAME).orEmpty(),
    versionCode = bundle.getLong(KEY_VERSION_CODE, 0L),
    accessibilityEnabled = bundle.getBoolean(KEY_ACCESSIBILITY_ENABLED, false),
    accessibilityConnected = bundle.getBoolean(KEY_ACCESSIBILITY_CONNECTED, false),
  )

  // ---- 截图 ----

  const val KEY_TARGET = "target"
  const val KEY_EXPECTED_WINDOW = "expectedWindow"
  const val KEY_SCREENSHOT = "screenshot"

  fun screenshotRequestBundle(target: String, expectedWindow: Bundle?): Bundle = Bundle().apply {
    putString(KEY_TARGET, target)
    expectedWindow?.let { putBundle(KEY_EXPECTED_WINDOW, it) }
  }

  // ---- 语义快照 ----

  const val KEY_SNAPSHOT = "snapshot"

  // ---- 小红书步骤预约 ----

  const val KEY_RESERVATION_ID = "reservationId"

  // ---- 通用错误 ----

  fun errorBundle(code: String, message: String): Bundle = Bundle().apply {
    putBundle(
      KEY_ERROR,
      Bundle().apply {
        putString(KEY_ERROR_CODE, code)
        putString(KEY_ERROR_MESSAGE, message)
      },
    )
  }

  fun errorOf(bundle: Bundle): Pair<String, String>? {
    val error = bundle.getBundle(KEY_ERROR) ?: return null
    val code = error.getString(KEY_ERROR_CODE) ?: return null
    return code to error.getString(KEY_ERROR_MESSAGE).orEmpty()
  }

  fun resultBundle(key: String, payload: Bundle): Bundle = Bundle().apply {
    putBundle(key, payload)
  }

  // ---- Map ↔ Bundle（小红书命令/结果与语义快照的嵌套结构） ----

  fun mapToBundle(map: Map<*, *>): Bundle {
    val bundle = Bundle()
    for ((rawKey, value) in map) {
      val key = rawKey as? String ?: continue
      when (value) {
        null -> bundle.putString(key, null)
        is String -> bundle.putString(key, value)
        is Boolean -> bundle.putBoolean(key, value)
        is Int -> bundle.putInt(key, value)
        is Long -> bundle.putLong(key, value)
        is Double -> bundle.putDouble(key, value)
        is Float -> bundle.putDouble(key, value.toDouble())
        is Map<*, *> -> bundle.putBundle(key, mapToBundle(value))
        is List<*> -> when {
          value.all { it is String } ->
            bundle.putStringArrayList(key, ArrayList(value.filterIsInstance<String>()))
          value.all { it is Map<*, *> } -> bundle.putParcelableArrayList(
            key,
            ArrayList(value.map { item -> mapToBundle(item as Map<*, *>) }),
          )
          else -> throw IllegalArgumentException("契约不支持的列表字段：$key")
        }
        else -> throw IllegalArgumentException("契约不支持的字段类型：$key=${value.javaClass.name}")
      }
    }
    return bundle
  }

  fun bundleToMap(bundle: Bundle): Map<String, Any?> {
    val map = LinkedHashMap<String, Any?>()
    for (key in bundle.keySet()) {
      @Suppress("DEPRECATION")
      map[key] = when (val value = bundle.get(key)) {
        is Bundle -> bundleToMap(value)
        is ArrayList<*> -> value.map { item ->
          when (item) {
            is Bundle -> bundleToMap(item)
            else -> item
          }
        }
        else -> value
      }
    }
    return map
  }
}
