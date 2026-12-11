package com.skylucky.kimiphone.accessibility.core.window

/** 调用方已完成隐私校验的窗口身份；截图与语义读取冻结的目标。 */
data class DeviceWindowIdentity(
  val packageName: String?,
  val windowId: Int,
)

/** 窗口快照与其采集时的 tracker revision，用于截图前后的 ABA 复核。 */
data class DeviceWindowRevisionSnapshot(
  val windowState: DeviceWindowState?,
  val revision: Long,
)

internal enum class DeviceCurrentWindowMismatch {
  WINDOW_UNAVAILABLE,
  WINDOW_CHANGED,
}

/** 截图与语义快照冻结共用同一份当前窗口身份比较。 */
internal fun compareExpectedCurrentWindow(
  expected: DeviceWindowIdentity,
  actual: DeviceWindowState?,
): DeviceCurrentWindowMismatch? {
  val actualWindowId = actual?.windowId
    ?: return DeviceCurrentWindowMismatch.WINDOW_UNAVAILABLE
  val actualIdentity = DeviceWindowIdentity(
    packageName = actual.packageName?.trim()?.lowercase(),
    windowId = actualWindowId,
  )
  val normalizedExpected = expected.copy(
    packageName = expected.packageName?.trim()?.lowercase(),
  )
  return if (actualIdentity == normalizedExpected) {
    null
  } else {
    DeviceCurrentWindowMismatch.WINDOW_CHANGED
  }
}
