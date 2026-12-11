package expo.modules.kimiphonenotifications

import android.Manifest
import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationManager
import android.content.Intent
import android.hardware.display.DisplayManager
import android.os.PowerManager
import android.view.Display
import expo.modules.backgroundruntime.ApplicationExecutionHost
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.LooperMode
import org.robolectric.shadows.ShadowSettings

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [33, 34])
@LooperMode(LooperMode.Mode.PAUSED)
class IncomingCallPresentationTest {
  private val context get() = RuntimeEnvironment.getApplication()
  private val manager get() = context.getSystemService(NotificationManager::class.java)
  private val callId = "incoming-presentation"
  private val payload = mapOf(
    "displayId" to NotificationPublisher.callDisplayId(callId), "callId" to callId,
    "aiId" to "ai", "aiName" to "测试 AI", "sessionId" to "session", "body" to "视频来电",
    "ringDurationMs" to 30_000,
  )

  @Before fun setup() {
    shadowOf(context).grantPermissions(Manifest.permission.POST_NOTIFICATIONS, Manifest.permission.VIBRATE)
    ShadowSettings.setCanDrawOverlays(false)
  }

  @After fun cleanup() {
    NotificationPublisher.dismissIncomingCall(context, callId)
    NotificationStateStore.consumePendingResponses(context)
    ShadowSettings.setCanDrawOverlays(false)
  }

  @Test fun `reads the actual keyguard and display instead of using app visibility`() {
    val keyguard = shadowOf(context.getSystemService(KeyguardManager::class.java))
    val power = shadowOf(context.getSystemService(PowerManager::class.java))
    val display = shadowOf(context.getSystemService(DisplayManager::class.java).getDisplay(Display.DEFAULT_DISPLAY))
    keyguard.setKeyguardLocked(false)
    power.setIsInteractive(true)
    display.setState(Display.STATE_ON)
    assertNull(incomingCallUnavailableReason(context))
    keyguard.setKeyguardLocked(true)
    assertEquals("deviceLocked", incomingCallUnavailableReason(context))
    keyguard.setKeyguardLocked(false)
    power.setIsInteractive(false)
    assertEquals("screenInactive", incomingCallUnavailableReason(context))
    power.setIsInteractive(true)
    display.setState(Display.STATE_OFF)
    assertEquals("screenInactive", incomingCallUnavailableReason(context))
  }

  @Test fun `foreground sends an open response without launching another Activity`() {
    assertEquals(true, NotificationPublisher.postIncomingCall(context, payload, foreground = true)["posted"])
    assertNull(shadowOf(context).nextStartedActivity)
    val response = NotificationStateStore.consumePendingResponses(context).single()
    assertEquals("open", response["notificationAction"])
    assertEquals(callId, response["callId"])
  }

  @Test fun `background notification offers a high priority route to the RavenCat page`() {
    assertEquals(true, NotificationPublisher.postIncomingCall(context, payload, foreground = false)["posted"])
    assertNull(shadowOf(context).nextStartedActivity)
    val notification = manager.activeNotifications.single().notification
    val channel = manager.getNotificationChannel(notification.channelId)
    assertEquals(NotificationManager.IMPORTANCE_HIGH, channel.importance)
    assertNull(channel.sound)
    assertFalse(channel.shouldVibrate())
    assertEquals(Notification.GROUP_ALERT_ALL, notification.groupAlertBehavior)
    assertEquals(Notification.VISIBILITY_PRIVATE, notification.visibility)
    assertEquals(30_000L, notification.timeoutAfter)
    assertNull(notification.fullScreenIntent)
    val intent = shadowOf(notification.contentIntent).savedIntent
    assertTrue(notification.contentIntent.isActivity)
    assertEquals(IncomingCallOpenActivity::class.java.name, intent.component!!.className)
    assertEquals("open", intent.getStringExtra("notificationAction"))
    assertEquals(callId, intent.getStringExtra("callId"))
    assertEquals(listOf("open", "reject"), notification.actions.map {
      shadowOf(it.actionIntent).savedIntent.getStringExtra("notificationAction")
    })
  }

  @Test fun `background with overlay permission attempts to open while preserving the banner`() {
    ShadowSettings.setCanDrawOverlays(true)
    assertEquals(true, NotificationPublisher.postIncomingCall(context, payload, foreground = false)["posted"])
    val intent = shadowOf(context).nextStartedActivity
    val entry = context.packageManager.getActivityInfo(intent.component!!, 0)
    assertEquals(IncomingCallOpenActivity::class.java.name, entry.name)
    assertTrue(entry.taskAffinity.isNullOrEmpty())
    assertEquals(callId, intent.getStringExtra("callId"))
    assertEquals(1, manager.activeNotifications.size)
  }

  @Test fun `declining a notification queues the call action without opening a screen`() {
    assertEquals(true, NotificationPublisher.postIncomingCall(context, payload, foreground = false)["posted"])
    val decline = manager.activeNotifications.single().notification.actions.map { it.actionIntent }
      .single { shadowOf(it).savedIntent.getStringExtra("notificationAction") == "reject" }
    assertTrue(decline.isBroadcast)

    NotificationActionReceiver().onReceive(context, Intent(shadowOf(decline).savedIntent))
    val pending = ApplicationExecutionHost.takePending()
    try {
      assertNull(shadowOf(context).nextStartedActivity)
      assertTrue(manager.activeNotifications.isEmpty())
      val response = NotificationStateStore.consumePendingResponses(context).single()
      assertEquals("reject", response["notificationAction"])
      assertEquals(callId, response["callId"])
      assertEquals("call_action", pending.single()["kind"])
      assertEquals(response, pending.single()["data"])
    } finally {
      pending.forEach { ApplicationExecutionHost.complete(it["id"] as String) }
    }
  }

  @Test fun `disabled notifications publish neither a banner nor a foreground action`() {
    shadowOf(manager).setNotificationsEnabled(false)
    assertEquals(false, NotificationPublisher.postIncomingCall(context, payload, foreground = true)["posted"])
    assertTrue(manager.activeNotifications.isEmpty())
    assertTrue(NotificationStateStore.consumePendingResponses(context).isEmpty())
  }

  @Test fun `a channel downgraded to the shade is reported as unavailable`() {
    NotificationChannelRegistry.ensureChannels(context)
    val id = NotificationChannelRegistry.INCOMING_CALL_BANNER_CHANNEL_ID
    manager.deleteNotificationChannel(id)
    manager.createNotificationChannel(android.app.NotificationChannel(id, "来电横幅", NotificationManager.IMPORTANCE_DEFAULT))
    val result = NotificationPublisher.postIncomingCall(context, payload, foreground = false)
    assertEquals("banner_disabled", result["status"])
    assertTrue(manager.activeNotifications.isEmpty())
  }
}
