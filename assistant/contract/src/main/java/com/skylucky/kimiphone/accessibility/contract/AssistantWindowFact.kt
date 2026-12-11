package com.skylucky.kimiphone.accessibility.contract

/**
 * 跨进程窗口事实。与主应用 DeviceWindowState 一一对应，外加单调递增
 * revision，用于订阅/首帧与后续事件的排序去重：旧快照不得覆盖新事件。
 */
data class AssistantWindowFact(
  val packageName: String?,
  val windowId: Int?,
  val title: String?,
  val detectionReliable: Boolean,
  val checkedAtEpochMs: Long,
  val source: String,
  val revision: Long,
)
