package com.skylucky.kimiphone.accessibility.contract

/**
 * 契约常量：包名映射、稳定组件名与权限名。
 *
 * 组件类名一旦发布不再改动——系统无障碍开关绑定的是组件名字符串，
 * 改名等于让所有已授权用户重新授权。
 */
object AssistantContract {
  /** AIDL 契约版本；两端握手时核对，不一致即视为版本不匹配。 */
  const val VERSION = 2

  const val HELPER_PACKAGE = "com.skylucky.kimiphone.accessibility"
  const val RAVENCAT_PACKAGE = "com.skylucky.kimiphone"
  const val DEV_SUFFIX = ".dev"

  /** 助手内稳定组件类名（不含包名前缀）。 */
  const val ACCESSIBILITY_SERVICE_CLASS =
    "com.skylucky.kimiphone.accessibility.service.RavenCatAccessibilityService"
  const val BINDER_SERVICE_CLASS =
    "com.skylucky.kimiphone.accessibility.service.AssistantBinderService"

  const val BIND_PERMISSION_SUFFIX = ".permission.BIND_ASSISTANT"

  /** 发布版 RavenCat 配发布版助手，开发版（.dev）配开发版助手，允许并装。 */
  fun helperPackageForClient(clientPackage: String): String {
    return HELPER_PACKAGE + if (clientPackage.endsWith(DEV_SUFFIX)) DEV_SUFFIX else ""
  }

  /** 助手端按变体推导唯一允许绑定的 RavenCat 包名。 */
  fun expectedClientPackage(helperPackage: String): String {
    return RAVENCAT_PACKAGE + if (helperPackage.endsWith(DEV_SUFFIX)) DEV_SUFFIX else ""
  }

  /** signature 级权限：只有同签名应用才能绑定助手 Binder 服务。 */
  fun bindPermission(helperPackage: String): String {
    return helperPackage + BIND_PERMISSION_SUFFIX
  }
}
