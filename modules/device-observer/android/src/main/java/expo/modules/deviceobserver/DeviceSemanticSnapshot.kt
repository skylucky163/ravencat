package expo.modules.deviceobserver

import expo.modules.kotlin.exception.CodedException

/**
 * 语义读取的桥接错误类型；读取实现（快照结构与 Reader）已迁入 assistant-core，
 * 内置与助手两条路径共用，跨进程错误 code 与本类的 reason 一一对应。
 */
internal class DeviceSemanticReadException(
  val reason: String,
  message: String,
  cause: Throwable? = null,
) : CodedException(
  "ERR_DEVICE_SEMANTIC_READ_${reason.uppercase()}",
  message,
  cause,
)
