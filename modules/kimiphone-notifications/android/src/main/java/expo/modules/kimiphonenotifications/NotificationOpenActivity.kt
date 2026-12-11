package expo.modules.kimiphonenotifications

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import expo.modules.androidoverlayruntime.CallPresentationReturn
import expo.modules.androidoverlayruntime.IncomingCallLaunchCover

/**
 * 消息、一起听和来电共用的透明通知入口。
 * 先持久化 navigation response，再把用户带回 RavenCat；不经过 Android 12+ 禁止的广播 trampoline。
 */
open class NotificationOpenActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    deliver(intent)
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    deliver(intent)
  }

  private fun deliver(source: Intent) {
    val launchIntent = packageManager.getLaunchIntentForPackage(packageName)
    val response = NotificationResponseDispatcher.buildResponse(source)
    val backgroundCallId = response?.takeIf {
      it["type"] == "ai-incoming-call" && !CallPresentationReturn.isAppVisible && launchIntent != null
    }?.let { it.getValue("callId") as String }
    response?.let {
      if (response["type"] == "ai-message" || response["type"] == "ai-message-summary") {
        NotificationPublisher.dismissConversation(applicationContext, response["conversationKey"] as? String)
      }
      if (backgroundCallId != null) {
        CallPresentationReturn.entered(backgroundCallId, true)
        IncomingCallLaunchCover.begin(backgroundCallId)
      } else if (response["type"] != "ai-incoming-call") {
        // 用户点击了另一个通知，当前打开动作已不再属于待呈现的来电。
        IncomingCallLaunchCover.cancel()
      }
      NotificationResponseDispatcher.recordForApp(applicationContext, response)
    }
    if (launchIntent != null) {
      launchIntent.addFlags(
        Intent.FLAG_ACTIVITY_NEW_TASK or
          Intent.FLAG_ACTIVITY_CLEAR_TOP or
          Intent.FLAG_ACTIVITY_SINGLE_TOP,
      )
      if (backgroundCallId != null) launchIntent.addFlags(Intent.FLAG_ACTIVITY_NO_ANIMATION)
      try {
        startActivity(launchIntent)
      } catch (failure: RuntimeException) {
        if (backgroundCallId != null) CallPresentationReturn.leave(backgroundCallId, null)
        throw failure
      }
    }
    finish()
  }
}

/** 单独的任务入口只控制 Activity 交接，通知动作仍由同一个分发器处理。 */
class IncomingCallOpenActivity : NotificationOpenActivity()
