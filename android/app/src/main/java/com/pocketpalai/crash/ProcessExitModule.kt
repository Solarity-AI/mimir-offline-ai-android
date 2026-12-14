package com.pocketpal.crash

import android.app.ActivityManager
import android.content.Context
import android.os.Build
import androidx.annotation.RequiresApi
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.annotations.ReactModule
import com.pocketpal.specs.NativeProcessExitSpec

/** Exposes the app's last process exits to the load sentinel (JS). */
@ReactModule(name = NativeProcessExitSpec.NAME)
class ProcessExitModule(reactContext: ReactApplicationContext) :
    NativeProcessExitSpec(reactContext) {

  override fun getName(): String = NativeProcessExitSpec.NAME

  override fun getExitHistory(maxCount: Double, promise: Promise) {
    val context = reactApplicationContext
    val records =
        ExitHistory.read(Build.VERSION.SDK_INT, context.packageName, maxCount.toInt()) { limit ->
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            fetch(context, limit)
          } else {
            emptyList()
          }
        }
    val list = Arguments.createArray()
    records?.forEach { record ->
      list.pushMap(
          Arguments.createMap().apply {
            putInt("reason", record.reason)
            putInt("importance", record.importance)
            putInt("status", record.status)
            putDouble("timestamp", record.timestamp.toDouble())
            putString("description", record.description ?: "")
          })
    }
    promise.resolve(
        Arguments.createMap().apply {
          putBoolean("supported", records != null)
          putArray("records", list)
        })
  }

  @RequiresApi(Build.VERSION_CODES.R)
  private fun fetch(context: Context, limit: Int): List<ExitRecord> {
    val manager =
        context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager ?: return emptyList()
    return manager.getHistoricalProcessExitReasons(null, 0, limit).map { info ->
      ExitRecord(
          processName = info.processName,
          reason = info.reason,
          importance = info.importance,
          status = info.status,
          timestamp = info.timestamp,
          description = info.description,
      )
    }
  }
}
