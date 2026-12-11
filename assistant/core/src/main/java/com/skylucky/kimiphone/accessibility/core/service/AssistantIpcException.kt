package com.skylucky.kimiphone.accessibility.core.service

/**
 * 无障碍能力统一错误：code 沿用主应用既有 DeviceScreenshotException /
 * DeviceSemanticReadException 的 reason 字符串。主应用内置服务经桥接映射回
 * CodedException，独立助手经 AssistantBundles.errorBundle 跨进程传输，
 * 两条路径在 JS 侧呈现与进程内时代完全一致。
 */
class AssistantIpcException(
  val code: String,
  message: String,
  cause: Throwable? = null,
) : Exception(message, cause)
