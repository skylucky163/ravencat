package expo.modules.androidoverlayruntime

import android.app.Activity
import android.graphics.Color
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout

/** 后台来电唤起时保护主窗口的旧页面，直到对应通话页完成第一帧。只在主线程使用。 */
object IncomingCallLaunchCover {
  private data class CoveredWindow(val decor: ViewGroup, val cover: View)

  private class Launch(val callId: String) {
    var window: CoveredWindow? = null
  }

  private var launch: Launch? = null

  fun begin(callId: String) {
    if (launch?.callId == callId) return
    launch?.let(::removeCover)
    launch = Launch(callId)
  }

  fun showBeforeWindowStart(activity: Activity) {
    val current = launch ?: return
    val decor = activity.window.decorView as ViewGroup
    if (current.window?.decor === decor) return
    removeCover(current)
    val theme = activity.obtainStyledAttributes(intArrayOf(android.R.attr.colorBackground))
    val color = try { theme.getColor(0, Color.BLACK) } finally { theme.recycle() }
    val cover = View(activity).apply {
      setBackgroundColor(color or Color.BLACK)
      isClickable = true
    }
    decor.addView(cover, FrameLayout.LayoutParams(-1, -1))
    current.window = CoveredWindow(decor, cover)
  }

  fun finishAfterDraw(callId: String, surface: View) {
    val current = launch ?: return
    val window = current.window ?: return
    if (current.callId != callId || surface.rootView !== window.decor) return
    // 路由已打开仍可能在等待通话数据或布局；由实际绘制的通话页交接，并隔离迟到帧。
    surface.postOnAnimation {
      if (launch === current && current.window === window && surface.rootView === window.decor) finish(callId)
    }
  }

  fun windowStopped(activity: Activity) {
    val current = launch ?: return
    val window = current.window ?: return
    if (window.decor !== activity.window.peekDecorView()) return
    if (activity.isChangingConfigurations) removeCover(current) else finish(current.callId)
  }

  fun finish(callId: String) {
    val current = launch ?: return
    if (current.callId != callId) return
    cancel()
  }

  fun cancel() {
    val current = launch ?: return
    launch = null
    removeCover(current)
  }

  private fun removeCover(launch: Launch) {
    val window = launch.window ?: return
    window.decor.removeView(window.cover)
    launch.window = null
  }
}
