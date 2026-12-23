package com.pocketpal.testmode

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.util.Log
import androidx.core.app.ServiceCompat
import com.facebook.react.HeadlessJsTaskService
import com.facebook.react.bridge.Arguments
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.pocketpal.BuildConfig
import com.pocketpal.R

/**
 * adb-only background proof run (#122). Started with
 * `adb shell am start-foreground-service -n com.solarityai.mimir/com.pocketpal.testmode.BackgroundProofService --es model <needle> --ei runs 3`,
 * it runs the `MimirBackgroundProof` headless task (load a downloaded model,
 * write answers with the local chat's code) in a foreground service with a
 * partial wake lock, so a locked, dozing phone keeps working. The manifest
 * guards it with the DUMP permission, which only the adb shell holds, so no
 * app and no screen can start it. Results go to logcat under
 * `[BackgroundProof]` (counts only). It is never restarted after a kill and
 * stops itself when the task ends. An optional `--ei threads <n>` loads with
 * n threads instead of the n_threads setting (#124).
 */
class BackgroundProofService : HeadlessJsTaskService() {

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // A service started with startForegroundService must enter the
        // foreground first, also when it then refuses the request.
        enterForeground(intent?.getStringExtra(EXTRA_MODEL))
        val request = BackgroundProofRequest.of(
            intent?.getStringExtra(EXTRA_MODEL),
            intent?.takeIf { it.hasExtra(EXTRA_RUNS) }?.getIntExtra(EXTRA_RUNS, 0),
            intent?.getStringExtra(EXTRA_PROMPT),
        )
        if (request == null) {
            Log.w(TAG, "[BackgroundProof] refused: no model named (extra \"$EXTRA_MODEL\")")
            stopSelf(startId)
            return START_NOT_STICKY
        }
        Log.i(TAG, "[BackgroundProof] service started for ${request.model}, ${request.runs} runs")
        super.onStartCommand(intent, flags, startId)
        // A kill must stay visible as a kill: never redeliver the request.
        return START_NOT_STICKY
    }

    override fun getTaskConfig(intent: Intent?): HeadlessJsTaskConfig? {
        val request = BackgroundProofRequest.of(
            intent?.getStringExtra(EXTRA_MODEL),
            intent?.takeIf { it.hasExtra(EXTRA_RUNS) }?.getIntExtra(EXTRA_RUNS, 0),
            intent?.getStringExtra(EXTRA_PROMPT),
        ) ?: return null
        val data = Arguments.createMap().apply {
            putString(EXTRA_MODEL, request.model)
            putInt(EXTRA_RUNS, request.runs)
            request.prompt?.let { putString(EXTRA_PROMPT, it) }
            intent?.getStringExtra(EXTRA_IMPORT)?.let { putString(EXTRA_IMPORT, it) }
            if (intent?.hasExtra(EXTRA_THREADS) == true) {
                putInt(EXTRA_THREADS, intent.getIntExtra(EXTRA_THREADS, 0))
            }
        }
        return HeadlessJsTaskConfig(TASK_KEY, data, 0L, true)
    }

    override fun onHeadlessJsTaskFinish(taskId: Int) {
        Log.i(TAG, "[BackgroundProof] task finished")
        super.onHeadlessJsTaskFinish(taskId)
    }

    override fun onTimeout(startId: Int, fgsType: Int) {
        // A platform timeout must not turn into a crash or a completed proof.
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    override fun onDestroy() {
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        Log.i(TAG, "[BackgroundProof] service ended")
        super.onDestroy()
    }

    private fun enterForeground(model: String?) {
        val manager = getSystemService(NotificationManager::class.java)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
            manager.getNotificationChannel(CHANNEL_ID) == null
        ) {
            manager.createNotificationChannel(
                NotificationChannel(
                    CHANNEL_ID,
                    getString(R.string.background_proof_channel_name),
                    NotificationManager.IMPORTANCE_LOW,
                )
            )
        }
        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(this, CHANNEL_ID)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
        }
        val notification = builder
            .setSmallIcon(android.R.drawable.stat_notify_sync)
            .setContentTitle(getString(R.string.background_proof_title))
            .setOngoing(true)
            .build()
        ServiceCompat.startForeground(
            this,
            NOTIFICATION_ID,
            notification,
            proofForegroundType(model),
        )
    }

    companion object {
        const val TASK_KEY = "MimirBackgroundProof"
        const val EXTRA_MODEL = "model"
        const val EXTRA_RUNS = "runs"
        const val EXTRA_PROMPT = "prompt"
        const val EXTRA_IMPORT = "import"
        const val EXTRA_THREADS = "threads"
        private const val TAG = "MimirProof"
        private const val CHANNEL_ID = "background_proof"
        private const val NOTIFICATION_ID = 0x4d50
    }
}

// Match the isolated tasks in index.js. The test harness stages the
// weights before launch. The sustained work is local inference and measurement.
private val ISOLATED_RUNS = setOf("mimir-long-answer", "mimir-catalog-check")

internal fun proofForegroundType(model: String?, sdk: Int = Build.VERSION.SDK_INT): Int = when {
    sdk >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE &&
        BuildConfig.FLAVOR == "e2e" && model in ISOLATED_RUNS ->
        ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
    sdk >= Build.VERSION_CODES.Q -> ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
    else -> 0
}

/**
 * The validated request of 1 adb start: model needles (a comma list loads
 * them in order) and 0 to 10 runs per model (0 loads only).
 */
data class BackgroundProofRequest(val model: String, val runs: Int, val prompt: String?) {
    companion object {
        const val DEFAULT_RUNS = 3
        const val MAX_RUNS = 10

        fun of(model: String?, runs: Int?, prompt: String?): BackgroundProofRequest? {
            val needle = model?.trim().orEmpty()
            if (needle.isEmpty()) return null
            return BackgroundProofRequest(
                needle,
                (runs ?: DEFAULT_RUNS).coerceIn(0, MAX_RUNS),
                prompt?.trim()?.takeIf { it.isNotEmpty() },
            )
        }
    }
}
