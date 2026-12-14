package com.pocketpal.capability

import android.content.Context
import android.os.Build
import com.pocketpal.HardwareInfoModule

/**
 * The checks themselves, run inside the `:capprobe` process only. Returns
 * `key=value` lines; anything here may crash or hang in a vendor driver, which
 * is why it never runs in the app process.
 */
class ProbeRunner(private val context: Context) {
  fun run(target: String): String {
    val facts = linkedMapOf<String, String>()
    val chipset = HardwareInfoModule.readChipset()
    facts["device.chipset"] = chipset
    facts["device.sdk"] = Build.VERSION.SDK_INT.toString()
    val memory = HardwareInfoModule.readMemoryInfo(context)
    facts["mem.totalBytes"] = memory.totalMem.toString()
    facts["mem.thresholdBytes"] = memory.threshold.toString()
    facts["mem.availBytes"] = memory.availMem.toString()

    if (!NativeProbe.load()) {
      facts[ProbeClient.PROBE_ERROR_KEY] = "no-probe-library"
      return ProbeLines.format(facts)
    }

    when (target) {
      ProbeTarget.OPENCL -> {
        // The GL renderer is what a renderer denylist matches on.
        val (renderer, vendor, version) = HardwareInfoModule.readGlStrings()
        facts["gl.renderer"] = renderer
        facts["gl.vendor"] = vendor
        facts["gl.version"] = version
        facts += ProbeLines.parse(NativeProbe.openCl())
      }
      ProbeTarget.HEXAGON -> {
        val native = ProbeLines.parse(NativeProbe.htp())
        facts += native
        facts += HtpSkeleton.check(native, chipset, ::readAssetHeader)
      }
      else -> facts[ProbeClient.PROBE_ERROR_KEY] = "unknown-target"
    }
    return ProbeLines.format(facts)
  }

  /** The first bytes of a packaged asset, or null when it is not packaged. */
  private fun readAssetHeader(path: String): ByteArray? = try {
    context.assets.open(path).use { input ->
      val header = ByteArray(HtpSkeleton.HEADER_BYTES)
      var read = 0
      while (read < header.size) {
        val n = input.read(header, read, header.size - read)
        if (n < 0) break
        read += n
      }
      if (read == header.size) header else null
    }
  } catch (_: Exception) {
    null
  }
}
