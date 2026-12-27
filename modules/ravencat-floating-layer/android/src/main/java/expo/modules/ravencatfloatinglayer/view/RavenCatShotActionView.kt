package expo.modules.ravencatfloatinglayer.view

import android.content.Context
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.util.TypedValue
import android.view.Gravity
import android.widget.TextView
import expo.modules.deviceobserver.AccessibilityProvider
import expo.modules.deviceobserver.AccessibilityProviderRouter
import expo.modules.deviceobserver.DeviceWindowObservationSubscription
import expo.modules.ravencatfloatinglayer.model.RavenCatOverlayIntent
import java.util.UUID

/** 截图入口收缩为输入框左侧的小圆钮，与发送键分处输入框两端，避免误触。 */
internal class RavenCatShotActionView(
  context: Context,
  onIntent: (RavenCatOverlayIntent) -> Unit,
  private val showHint: (String?) -> Unit,
) : TextView(context) {
  private var accessSubscription: DeviceWindowObservationSubscription? = null

  init {
    text = "Shot"
    setTextSize(TypedValue.COMPLEX_UNIT_DIP, 11f)
    gravity = Gravity.CENTER
    setTextColor(Color.parseColor("#374151"))
    background = GradientDrawable().apply {
      shape = GradientDrawable.OVAL
      setColor(Color.parseColor("#FFFFFF"))
      setStroke(dp(1), Color.parseColor("#E5E7EB"))
    }
    isClickable = true
    isFocusable = true
    contentDescription = "截取当前屏幕并暂存到输入区"
    setOnClickListener {
      // 断开时无法锁定目标窗口。仅在用户再次点 Shot 时发起新截图，避免恢复后截到别的页面。
      if (refreshAccessHint()) {
        onIntent(RavenCatOverlayIntent.Shot(buildCorrelationId()))
      } else if (accessSubscription == null) {
        accessSubscription = AccessibilityProviderRouter.observeServiceChanges(context) {
          refreshAccessHint()
        }
        refreshAccessHint()
      }
    }
  }

  private fun refreshAccessHint(): Boolean {
    val access = AccessibilityProviderRouter.selectedServiceState(context)
    if (access.enabled && access.connected) {
      clearHint()
      return true
    }
    val name = if (access.provider == AccessibilityProvider.ASSISTANT) "RavenCat 无障碍助手" else "RavenCat 设备观察"
    showHint(if (access.enabled) {
      "「$name」已开启，等待连接后再点 Shot。"
    } else {
      "请用系统无障碍快捷按钮开启「$name」，再点 Shot。未设置快捷方式可前往系统无障碍设置。"
    })
    return false
  }

  private fun clearHint() {
    accessSubscription?.cancel()
    accessSubscription = null
    showHint(null)
  }

  override fun onDetachedFromWindow() {
    clearHint()
    super.onDetachedFromWindow()
  }

  private fun buildCorrelationId(): String {
    return "floating_${System.currentTimeMillis()}_${UUID.randomUUID().toString().take(8)}"
  }

  private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()
}
