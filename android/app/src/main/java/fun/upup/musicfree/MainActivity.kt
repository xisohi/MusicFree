package `fun`.upup.musicfree

import expo.modules.ReactActivityDelegateWrapper
import expo.modules.splashscreen.SplashScreenManager

import android.os.Bundle
import android.os.Process
import android.os.SystemClock
import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint.fabricEnabled
import com.facebook.react.defaults.DefaultReactActivityDelegate
import java.io.File
import java.io.FileWriter

class MainActivity : ReactActivity() {

  /**
   * Returns the name of the main component registered from JavaScript. This is used to schedule
   * rendering of the component.
   */
  override fun getMainComponentName(): String = "MusicFree"

  /**
   * Returns the instance of the [ReactActivityDelegate]. We use [DefaultReactActivityDelegate]
   * which allows you to enable New Architecture with a single boolean flags [fabricEnabled]
   */
  override fun createReactActivityDelegate(): ReactActivityDelegate =
      ReactActivityDelegateWrapper(this, BuildConfig.IS_NEW_ARCHITECTURE_ENABLED, DefaultReactActivityDelegate(this, mainComponentName, fabricEnabled))

  // https://reactnavigation.org/docs/getting-started/#installing-dependencies-into-a-bare-react-native-project
  override fun onCreate(savedInstanceState: Bundle?) {
      SplashScreenManager.registerOnActivity(this)
      super.onCreate(null);
      writeStartupLog("Activity onCreate")
  }

  override fun onResume() {
      super.onResume()
      writeStartupLog("Activity onResume")
  }

  /**
   * 启动耗时打点：写入 /sdcard/Android/data/包名/files/startup_native.log
   * 与 JS 侧的 startup.log 使用同一个墙钟时间轴，可直接对比，定位慢在哪一段。
   * 任何异常都静默忽略，绝不影响启动。
   */
  private fun writeStartupLog(stage: String) {
      try {
          val dir = getExternalFilesDir(null) ?: return
          val file = File(dir, "startup_native.log")
          val elapsed = SystemClock.elapsedRealtime()
          val sinceProcess = elapsed - Process.getStartElapsedRealtime()
          FileWriter(file, true).use { writer ->
              writer.write(
                  "${System.currentTimeMillis()} | sinceProcess=${sinceProcess}ms | $stage\n"
              )
          }
      } catch (_: Throwable) {
      }
  }
}
