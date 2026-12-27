package expo.modules.ravencatfloatinglayer.view

import android.app.Activity
import android.content.ComponentName
import android.os.Looper
import android.provider.Settings
import com.skylucky.kimiphone.accessibility.core.service.RavenCatAccessibilityCoreService
import expo.modules.deviceobserver.AccessibilityProviderRouter
import expo.modules.deviceobserver.DeviceObserverAccessibilityService
import expo.modules.ravencatfloatinglayer.model.RavenCatOverlayIntent
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class RavenCatShotAccessTest {
  class TestService : RavenCatAccessibilityCoreService() {
    fun connect() = onServiceConnected()
  }

  @Test fun shortcutUpdatesGuidanceWithoutDispatchingAnUnconfirmedScreenshot() {
    val activity = Robolectric.buildActivity(Activity::class.java).setup().visible().get()
    AccessibilityProviderRouter.ensureFacts(activity)
    val intents = mutableListOf<RavenCatOverlayIntent>()
    var hint: String? = null
    val shot = RavenCatShotActionView(activity, { intents.add(it) }, { hint = it })
    activity.setContentView(shot)
    fun setEnabled(value: String) {
      Settings.Secure.putString(activity.contentResolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES, value)
      shadowOf(Looper.getMainLooper()).idle()
    }
    setEnabled("")
    shot.performClick()
    assertTrue(hint.orEmpty().contains("快捷"))
    setEnabled(ComponentName(activity, DeviceObserverAccessibilityService::class.java).flattenToString())
    assertTrue(hint.orEmpty().contains("连接"))
    setEnabled("")
    assertTrue(hint.orEmpty().contains("快捷"))
    assertTrue(intents.isEmpty())
    setEnabled(ComponentName(activity, DeviceObserverAccessibilityService::class.java).flattenToString())
    val service = Robolectric.buildService(TestService::class.java).create()
    service.get().connect()
    shadowOf(Looper.getMainLooper()).idle()
    assertNull(hint)
    assertTrue(intents.isEmpty())
    shot.performClick()
    assertTrue(intents.single() is RavenCatOverlayIntent.Shot)
    service.destroy()
    shot.performClick()
    assertNotNull(hint)
    assertEquals(1, intents.size)
    activity.setContentView(android.view.View(activity))
    assertNull(hint)
  }
}
