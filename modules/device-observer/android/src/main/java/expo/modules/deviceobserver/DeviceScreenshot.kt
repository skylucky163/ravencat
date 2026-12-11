package expo.modules.deviceobserver

/** 设备观察截图的冻结结果：文件在主应用私有缓存，像素两条 Provider 路径各自写入。 */
internal data class DeviceScreenshot(
  val uri: String,
  val width: Int,
  val height: Int,
  val mimeType: String,
  val capturedAtEpochMs: Long,
  val packageName: String?,
  val windowId: Int?,
  val source: String,
) {
  fun toMap(): Map<String, Any?> {
    return mapOf(
      "uri" to uri,
      "width" to width,
      "height" to height,
      "mimeType" to mimeType,
      "capturedAtEpochMs" to capturedAtEpochMs,
      "packageName" to packageName,
      "windowId" to windowId,
      "source" to source,
    )
  }
}
