package expo.modules.kimiphonenotifications

import expo.modules.androidoverlayruntime.CallPresentationReturn
import expo.modules.androidoverlayruntime.IncomingCallLaunchCover
import android.app.Activity
import android.app.Application
import android.content.Context
import android.os.Bundle
import com.facebook.react.ReactActivity
import expo.modules.core.interfaces.ApplicationLifecycleListener
import expo.modules.core.interfaces.Package

/** 在 JS 冷启动之前观察 React 主界面，透明通知入口不改变本次来电的来源。 */
class KimiPhoneNotificationsPackage : Package {
  override fun createApplicationLifecycleListeners(context: Context): List<ApplicationLifecycleListener> =
    listOf(object : ApplicationLifecycleListener {
      override fun onCreate(application: Application) {
        application.registerActivityLifecycleCallbacks(object : Application.ActivityLifecycleCallbacks {
          override fun onActivityPreStarted(activity: Activity) {
            if (activity is ReactActivity) IncomingCallLaunchCover.showBeforeWindowStart(activity)
          }
          override fun onActivityStarted(activity: Activity) {
            if (activity is ReactActivity) CallPresentationReturn.started(activity)
          }
          override fun onActivityStopped(activity: Activity) {
            if (activity is ReactActivity) IncomingCallLaunchCover.windowStopped(activity)
            CallPresentationReturn.stopped(activity)
          }
          override fun onActivityDestroyed(activity: Activity) {
            if (activity is ReactActivity) IncomingCallLaunchCover.windowStopped(activity)
            CallPresentationReturn.stopped(activity)
          }
          override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) {}
          override fun onActivityResumed(activity: Activity) {}
          override fun onActivityPaused(activity: Activity) {}
          override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) {}
        })
      }
    })
}
