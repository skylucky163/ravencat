package com.skylucky.kimiphone.accessibility.service

import com.skylucky.kimiphone.accessibility.core.service.RavenCatAccessibilityCoreService

/**
 * 助手 APK 的无障碍服务组件，实现全部在 core 基类。
 *
 * 类名由契约固定（AssistantContract.ACCESSIBILITY_SERVICE_CLASS）：系统无障碍开关
 * 绑定的是组件名字符串，改名等于让所有已授权用户重新授权。
 */
class RavenCatAccessibilityService : RavenCatAccessibilityCoreService()
