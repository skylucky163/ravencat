package expo.modules.kimiphonenotifications

import expo.modules.androidoverlayruntime.CallPresentationReturn
import expo.modules.androidoverlayruntime.IncomingCallLaunchCover
import android.app.Activity
import android.content.ComponentName
import android.content.Intent
import android.content.IntentFilter
import android.os.Looper
import android.view.View
import android.view.ViewGroup
import org.junit.After
import org.junit.Before
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.time.Duration

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [33])
class CallPresentationReturnTest {
  class TaskActivity : Activity() {
    var backgroundCount = 0
    override fun moveTaskToBack(nonRoot: Boolean): Boolean { backgroundCount++; return true }
  }

  private val activities = mutableListOf<TaskActivity>()
  private fun mainActivity() = Robolectric.buildActivity(TaskActivity::class.java).get().also { activities.add(it) }

  @Before
  fun setup() {
    val app = RuntimeEnvironment.getApplication()
    val entry = ComponentName(app.packageName, TaskActivity::class.java.name)
    val packages = shadowOf(app.packageManager)
    packages.addActivityIfNotPresent(entry).exported = true
    packages.addIntentFilterForActivity(entry, IntentFilter(Intent.ACTION_MAIN).apply { addCategory(Intent.CATEGORY_LAUNCHER) })
  }

  @After
  fun cleanup() {
    activities.forEach { CallPresentationReturn.stopped(it) }
    IncomingCallLaunchCover.cancel()
    NotificationStateStore.consumePendingResponses(RuntimeEnvironment.getApplication())
  }

  @Test
  fun `in app calls preserve the foreground task`() {
    val activity = mainActivity()
    CallPresentationReturn.started(activity)
    assertTrue(CallPresentationReturn.isAppVisible)
    CallPresentationReturn.entered("internal", false)
    CallPresentationReturn.leave("internal", activity)
    assertEquals(0, activity.backgroundCount)
    CallPresentationReturn.stopped(activity)
    assertFalse(CallPresentationReturn.isAppVisible)
  }

  @Test
  fun `each external restoration returns once and does not inherit the previous entry`() {
    val activity = mainActivity()
    CallPresentationReturn.entered("external", true)
    CallPresentationReturn.leave("old-call", activity)
    assertEquals(0, activity.backgroundCount)
    CallPresentationReturn.leave("external", activity)
    CallPresentationReturn.leave("external", activity)
    assertEquals(1, activity.backgroundCount)
    CallPresentationReturn.entered("external", false)
    CallPresentationReturn.leave("external", activity)
    assertEquals(1, activity.backgroundCount)
    CallPresentationReturn.entered("external", true)
    CallPresentationReturn.leave("external", activity)
    assertEquals(2, activity.backgroundCount)
    CallPresentationReturn.leave("external", activity)
    assertEquals(2, activity.backgroundCount)
  }

  private fun incomingIntent() = Intent(RuntimeEnvironment.getApplication(), IncomingCallOpenActivity::class.java)
    .putExtra("type", "ai-incoming-call")
    .putExtra("notificationId", "notification-call")
    .putExtra("callId", "incoming")
    .putExtra("aiName", "AI")
    .putExtra("notificationAction", "open")

  @Test
  fun `clicking the notification while in the app keeps the current task`() {
    val main = mainActivity()
    CallPresentationReturn.started(main)
    Robolectric.buildActivity(IncomingCallOpenActivity::class.java, incomingIntent()).create()
    CallPresentationReturn.leave("incoming", main)
    assertEquals(0, main.backgroundCount)
  }

  @Test
  fun `opening externally keeps that source when the same banner is tapped again in the app`() {
    Robolectric.buildActivity(IncomingCallOpenActivity::class.java, incomingIntent()).create()
    val main = mainActivity()
    CallPresentationReturn.started(main)
    Robolectric.buildActivity(IncomingCallOpenActivity::class.java, incomingIntent()).create()
    CallPresentationReturn.leave("incoming", main)
    assertEquals(1, main.backgroundCount)
    CallPresentationReturn.stopped(main)
  }

  @Test
  fun `background launch covers the previous page until this call's frame or exit`() {
    Robolectric.buildActivity(IncomingCallOpenActivity::class.java, incomingIntent()).create()
    val main = Robolectric.buildActivity(TaskActivity::class.java).setup()
    val activity = main.get()
    val callPage = View(activity)
    activity.setContentView(callPage)
    val decor = activity.window.decorView as ViewGroup
    val baseCount = decor.childCount
    try {
      IncomingCallLaunchCover.showBeforeWindowStart(activity)
      assertEquals(baseCount + 1, decor.childCount)
      IncomingCallLaunchCover.finishAfterDraw("old-call", callPage)
      val looper = shadowOf(Looper.getMainLooper())
      looper.idleFor(Duration.ofMillis(32))
      assertEquals(baseCount + 1, decor.childCount)

      IncomingCallLaunchCover.finishAfterDraw("incoming", callPage)
      IncomingCallLaunchCover.finish("incoming")
      IncomingCallLaunchCover.begin("incoming")
      IncomingCallLaunchCover.showBeforeWindowStart(activity)
      looper.idleFor(Duration.ofMillis(32))
      assertEquals(baseCount + 1, decor.childCount)

      IncomingCallLaunchCover.finishAfterDraw("incoming", callPage)
      looper.idleFor(Duration.ofMillis(32))
      assertEquals(baseCount, decor.childCount)

      IncomingCallLaunchCover.begin("incoming")
      IncomingCallLaunchCover.showBeforeWindowStart(activity)
      CallPresentationReturn.leave("incoming", activity)
      assertEquals(baseCount, decor.childCount)
    } finally {
      main.pause().stop().destroy()
    }
  }
}
