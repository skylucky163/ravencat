package expo.modules.ravencatfloatinglayer.service

import android.app.Notification
import android.app.NotificationManager
import android.content.Intent
import android.net.Uri
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf

/** 覆盖通知栏和系统渠道设置里的显示文案，以及点击通知后的去向。 */
@RunWith(RobolectricTestRunner::class)
class RavenCatOverlayNotificationTest {
  @Test
  fun `notification and channel show the RavenCat name`() {
    val context = RuntimeEnvironment.getApplication()
    val notification = RavenCatOverlayNotification.build(context)
    val manager = context.getSystemService(NotificationManager::class.java)
    val channel = manager.getNotificationChannel(notification.channelId)

    assertEquals("RavenCat 悬浮交互", notification.extras.getCharSequence(Notification.EXTRA_TITLE))
    assertEquals("RavenCat 悬浮球正在运行", notification.extras.getCharSequence(Notification.EXTRA_TEXT))
    assertEquals("RavenCat 悬浮交互", channel.name)
    assertEquals("RavenCat 悬浮球正在运行", channel.description)
  }

  @Test
  fun `notification click opens floating interaction settings`() {
    val context = RuntimeEnvironment.getApplication()
    val notification = RavenCatOverlayNotification.build(context)

    notification.contentIntent.send()

    val launchedIntent = shadowOf(context).nextStartedActivity
    assertEquals(Intent.ACTION_VIEW, launchedIntent.action)
    assertEquals(
      Uri.parse("exp+kimiphone:///raven-cat/floating-interaction"),
      launchedIntent.data,
    )
    assertEquals(context.packageName, launchedIntent.`package`)
  }
}
