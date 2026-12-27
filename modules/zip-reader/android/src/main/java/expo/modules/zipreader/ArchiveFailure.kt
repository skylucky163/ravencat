package expo.modules.zipreader

import java.io.IOException

/** 归档与文件边界错误：code 供 JS 日志识别，message 直接面向用户。 */
internal class ArchiveFailure(val code: String, message: String, cause: Throwable? = null) : IOException(message, cause)
