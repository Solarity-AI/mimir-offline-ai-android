package com.pocketpal.capability

import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.annotations.ReactModule
import com.pocketpal.BuildConfig
import com.pocketpal.specs.NativeCapabilityBrokerSpec
import java.io.File
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/**
 * JS entry to the capability probe (src/specs/NativeCapabilityBroker.ts).
 * Each call runs one probe in the `:capprobe` process and resolves with its
 * `key=value` lines; a probe crash or hang resolves as a status, never as a
 * rejection, and never takes the app down.
 */
@ReactModule(name = NativeCapabilityBrokerSpec.NAME)
class CapabilityBrokerModule(reactContext: ReactApplicationContext) :
    NativeCapabilityBrokerSpec(reactContext) {

  // One probe at a time: two probe processes would race for the same driver.
  private val probes: ExecutorService = Executors.newSingleThreadExecutor()

  override fun getName(): String = NativeCapabilityBrokerSpec.NAME

  override fun runProbe(target: String, timeoutMs: Double, promise: Promise) {
    val timeout = timeoutMs.toLong().coerceIn(MIN_TIMEOUT_MS, MAX_TIMEOUT_MS)
    try {
      probes.execute {
        val lines = ProbeClient.run(
            ServiceProbeTransport(reactApplicationContext),
            target,
            simulatedFailure(),
            timeout,
        )
        promise.resolve(lines)
      }
    } catch (e: Exception) {
      promise.reject("ERROR", e.message)
    }
  }

  override fun invalidate() {
    probes.shutdownNow()
    super.invalidate()
  }

  // Debug builds only: `crash` or `hang` in this file makes every probe fail
  // that way, so the fallback can be checked on a phone with a good driver:
  //   adb shell "echo crash > /sdcard/Android/data/<app id>/files/capprobe-simulate"
  private fun simulatedFailure(): String? {
    if (!BuildConfig.DEBUG) return null
    val dir = reactApplicationContext.getExternalFilesDir(null) ?: return null
    return try {
      File(dir, SIMULATE_FILE).takeIf { it.isFile }?.readText()?.trim()
          ?.takeIf {
            it == CapabilityProbeService.SIMULATE_CRASH ||
                it == CapabilityProbeService.SIMULATE_HANG
          }
    } catch (_: Exception) {
      null
    }
  }

  companion object {
    const val SIMULATE_FILE = "capprobe-simulate"
    const val MIN_TIMEOUT_MS = 1_000L
    const val MAX_TIMEOUT_MS = 60_000L
  }
}
