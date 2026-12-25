package com.pocketpal

import android.content.Intent
import android.view.WindowManager
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.annotations.ReactModule
import com.pocketpal.specs.NativeKeepAwakeSpec

@ReactModule(name = NativeKeepAwakeSpec.NAME)
class KeepAwakeModule(reactContext: ReactApplicationContext) :
    NativeKeepAwakeSpec(reactContext) {

  override fun setAnswering(active: Boolean) {
    val context = reactApplicationContext
    val intent = Intent(context, AnswerService::class.java)
    try {
      // Start from the visible send action. A fast Stop can precede promotion.
      if (active) context.startService(intent) else context.stopService(intent)
    } catch (_: RuntimeException) {
      // If already backgrounded, keep the existing run and let it resume.
    }
  }

  override fun activate() {
    val activity = reactApplicationContext.currentActivity ?: return
    activity.runOnUiThread {
      activity.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }
  }

  override fun deactivate() {
    val activity = reactApplicationContext.currentActivity ?: return
    activity.runOnUiThread {
      activity.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }
  }
}

