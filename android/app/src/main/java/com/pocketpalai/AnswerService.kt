package com.pocketpal

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat

/** Keeps the existing local chat run alive. Never starts, repeats or reads a prompt. */
class AnswerService : Service() {
    private val main = Handler(Looper.getMainLooper())
    private var wake: PowerManager.WakeLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        try {
            if (Build.VERSION.SDK_INT >= 26) {
                getSystemService(NotificationManager::class.java).createNotificationChannel(
                    NotificationChannel(CHANNEL, getString(R.string.answer_channel), NotificationManager.IMPORTANCE_LOW)
                )
            }
            val notice = NotificationCompat.Builder(this, CHANNEL)
                .setSmallIcon(android.R.drawable.stat_notify_sync)
                .setContentTitle(getString(R.string.writing_answer))
                .setSilent(true)
                .setOngoing(true)
                .build()
            val type = if (Build.VERSION.SDK_INT >= 34) ServiceInfo.FOREGROUND_SERVICE_TYPE_SHORT_SERVICE else 0
            ServiceCompat.startForeground(this, 0x4d41, notice, type)
            // A long answer may continue on return. Never outlive the short-service limit.
            main.postDelayed({ stopSelf(startId) }, MAX_MS)
            val lock = wake ?: getSystemService(PowerManager::class.java)
                .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Mimir:answer")
                .apply { setReferenceCounted(false) }
            wake = lock
            lock.acquire(MAX_MS)
        } catch (_: RuntimeException) {
            // The app may have left the foreground before promotion.
            stopSelf(startId)
        }
        return START_NOT_STICKY
    }

    override fun onTimeout(startId: Int) = stopSelf(startId)
    override fun onTimeout(startId: Int, fgsType: Int) = stopSelf(startId)

    override fun onDestroy() {
        main.removeCallbacksAndMessages(null)
        wake?.let { if (it.isHeld) it.release() }
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        super.onDestroy()
    }

    private companion object {
        const val CHANNEL = "chat_answers"
        const val MAX_MS = 150_000L
    }
}
