package com.pocketpal.capability

import android.app.Service
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.os.Message
import android.os.Messenger
import android.os.Process
import android.os.RemoteException
import com.pocketpal.BuildConfig

/**
 * Runs the capability probe in its own process (`android:process=":capprobe"`
 * in the manifest), so a GPU or NPU driver that crashes, exits or hangs ends
 * this process, never the app. The app binds, sends [MSG_RUN] with a target,
 * gets this process's pid ([MSG_STARTED], so it can kill a hung probe) and
 * then the report ([MSG_REPORT]). One probe per process: on unbind the
 * process exits, so a driver's state never carries over to the next probe.
 */
class CapabilityProbeService : Service() {
  private lateinit var worker: HandlerThread
  private lateinit var messenger: Messenger

  override fun onCreate() {
    super.onCreate()
    worker = HandlerThread("capprobe").also { it.start() }
    messenger = Messenger(Handler(worker.looper) { message ->
      handle(message)
      true
    })
  }

  override fun onBind(intent: Intent): IBinder = messenger.binder

  override fun onUnbind(intent: Intent): Boolean {
    // The app has its report (or gave up); nothing in here is worth keeping.
    Process.killProcess(Process.myPid())
    return false
  }

  private fun handle(message: Message) {
    if (message.what != MSG_RUN) return
    val reply = message.replyTo ?: return
    val target = message.data.getString(KEY_TARGET).orEmpty()
    val simulate = message.data.getString(KEY_SIMULATE)

    send(reply, Message.obtain(null, MSG_STARTED, Process.myPid(), 0))
    if (BuildConfig.DEBUG) {
      simulateFailure(simulate)
    }
    // Only a native death (driver crash, exit) may read as `probe-crashed`. A
    // bug in this Kotlin code is reported as an error, which the app maps to
    // "no probe", so it can never block a working backend.
    val lines = try {
      ProbeRunner(applicationContext).run(target)
    } catch (e: Throwable) {
      ProbeLines.format(mapOf(ProbeClient.PROBE_ERROR_KEY to e.javaClass.simpleName))
    }
    send(reply, Message.obtain(null, MSG_REPORT).apply {
      data = Bundle().apply { putString(KEY_LINES, lines) }
    })
  }

  // Debug builds only: lets a phone check the crash and hang paths without a
  // broken driver (see CapabilityBrokerModule.SIMULATE_FILE).
  private fun simulateFailure(simulate: String?) {
    when (simulate) {
      SIMULATE_CRASH -> {
        if (NativeProbe.load()) NativeProbe.crashForTest()
        Process.killProcess(Process.myPid())
      }
      SIMULATE_HANG -> Thread.sleep(Long.MAX_VALUE)
    }
  }

  private fun send(to: Messenger, message: Message) {
    try {
      to.send(message)
    } catch (_: RemoteException) {
      // The app went away; nobody is waiting for this probe.
    }
  }

  companion object {
    const val MSG_RUN = 1
    const val MSG_STARTED = 2
    const val MSG_REPORT = 3

    const val KEY_TARGET = "target"
    const val KEY_SIMULATE = "simulate"
    const val KEY_LINES = "lines"

    /** Must match `android:process` in AndroidManifest.xml. */
    const val PROCESS_SUFFIX = ":capprobe"

    const val SIMULATE_CRASH = "crash"
    const val SIMULATE_HANG = "hang"
  }
}
