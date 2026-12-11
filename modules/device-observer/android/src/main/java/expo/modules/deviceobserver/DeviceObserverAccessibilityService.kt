package expo.modules.deviceobserver

import com.skylucky.kimiphone.accessibility.core.service.RavenCatAccessibilityCoreService

/**
 * 主应用内置无障碍服务：assistant-core 共享实现的薄子类。
 *
 * 包名、组件名与系统注册保持不变，已授权用户升级后不受影响；
 * 窗口事实、语义读屏与截屏的全部实现都在 core 中，独立助手 APK
 * 的服务同为该基类的子类，两种方式复用同一套实现。
 */
class DeviceObserverAccessibilityService : RavenCatAccessibilityCoreService()
