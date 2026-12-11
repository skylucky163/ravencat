package expo.modules.ravencatfloatinglayer

import android.content.Context
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import java.util.concurrent.CountDownLatch
import java.util.concurrent.CyclicBarrier
import java.util.concurrent.TimeUnit

/** 验证并发写入完成回执时保留两次投递的身份。 */
@RunWith(RobolectricTestRunner::class)
class RavenCatCompanionWakeStoreConcurrencyTest {
  @Suppress("DEPRECATION")
  private val context: Context = RuntimeEnvironment.getApplication()

  @Test
  fun `concurrent completion ring mutations keep both delivery ids`() {
    repeat(50) {
      RavenCatCompanionWakeStore.clearAllForFactoryReset(context)
      val barrier = CyclicBarrier(2)
      val done = CountDownLatch(2)

      val first = Thread {
        barrier.await()
        RavenCatCompanionWakeStore.recordRunnerCompletion(context, "schedule-a@tok-a", true, null)
        done.countDown()
      }
      val second = Thread {
        barrier.await()
        RavenCatCompanionWakeStore.recordRunnerCompletion(context, "schedule-b@tok-b", true, null)
        done.countDown()
      }
      first.start()
      second.start()
      assertTrue(done.await(5, TimeUnit.SECONDS))

      assertTrue(RavenCatCompanionWakeStore.hasRecentRunnerCompletion(context, "schedule-a@tok-a"))
      assertTrue(RavenCatCompanionWakeStore.hasRecentRunnerCompletion(context, "schedule-b@tok-b"))
    }
  }
}
