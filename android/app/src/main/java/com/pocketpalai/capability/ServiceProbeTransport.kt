package com.pocketpal.capability

import android.app.ActivityManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.os.Bundle
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.os.Message
import android.os.Messenger
import android.os.Process
import android.os.RemoteException
import java.util.concurrent.atomic.AtomicInteger

/**
 * The app-process side of one probe: binds [CapabilityProbeService] in the
 * `:capprobe` process and turns its replies and its death into [ProbeEvents].
 * Use one instance per probe.
 */
class ServiceProbeTransport(private val context: Context) : ProbeTransport {
  private val replies = HandlerThread("capprobe-client").also { it.start() }
  private val probePid = AtomicInteger(0)
  private var connection: ServiceConnection? = null

  override fun start(target: String, simulate: String?, events: ProbeEvents): Boolean {
    val inbox = Messenger(Handler(replies.looper) { message ->
      when (message.what) {
        CapabilityProbeService.MSG_STARTED -> probePid.set(message.arg1)
        CapabilityProbeService.MSG_REPORT -> events.report(
            message.data.getString(CapabilityProbeService.KEY_LINES).orEmpty(),
        )
      }
      true
    })
    val binding = object : ServiceConnection {
      override fun onServiceConnected(name: ComponentName, binder: IBinder) {
        val run = Message.obtain(null, CapabilityProbeService.MSG_RUN).apply {
          replyTo = inbox
          data = Bundle().apply {
            putString(CapabilityProbeService.KEY_TARGET, target)
            putString(CapabilityProbeService.KEY_SIMULATE, simulate)
          }
        }
        try {
          Messenger(binder).send(run)
        } catch (_: RemoteException) {
          events.died("send-failed")
        }
      }

      // Called when the probe process dies while bound: a crash or exit().
      override fun onServiceDisconnected(name: ComponentName) {
        events.died("disconnected")
      }

      override fun onBindingDied(name: ComponentName) {
        events.died("binding-died")
      }

      override fun onNullBinding(name: ComponentName) {
        events.unavailable("null-binding")
      }
    }
    connection = binding
    return context.bindService(
        Intent(context, CapabilityProbeService::class.java),
        binding,
        Context.BIND_AUTO_CREATE,
    )
  }

  override fun kill() {
    val pid = probePid.get().takeIf { it > 0 } ?: findProbePid() ?: return
    // Same app uid, so this is allowed; never the app process itself.
    if (pid != Process.myPid()) Process.killProcess(pid)
  }

  override fun close() {
    // Unbinding right away also stops BIND_AUTO_CREATE from restarting a
    // crashed probe in a loop.
    connection?.let { binding ->
      try {
        context.unbindService(binding)
      } catch (_: IllegalArgumentException) {
        // Never bound.
      }
    }
    connection = null
    replies.quitSafely()
  }

  // A probe that hung before it could send its pid.
  private fun findProbePid(): Int? {
    val manager = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
    val name = context.packageName + CapabilityProbeService.PROCESS_SUFFIX
    return manager?.runningAppProcesses?.firstOrNull { it.processName == name }?.pid
  }
}
