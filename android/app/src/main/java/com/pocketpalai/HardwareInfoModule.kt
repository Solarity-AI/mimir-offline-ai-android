package com.pocketpal

import com.facebook.react.bridge.*
import com.facebook.react.module.annotations.ReactModule
import com.pocketpal.specs.NativeHardwareInfoSpec
import android.os.Build
import android.os.Debug
import java.io.File
import java.util.regex.Pattern
import android.opengl.GLES20
import javax.microedition.khronos.egl.EGL10
import javax.microedition.khronos.egl.EGLConfig
import javax.microedition.khronos.egl.EGLContext
import javax.microedition.khronos.egl.EGLDisplay
import android.app.ActivityManager
import android.content.Context
import android.content.ComponentCallbacks2
import android.content.res.Configuration
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import java.net.Inet4Address
import org.json.JSONArray
import org.json.JSONObject

@ReactModule(name = NativeHardwareInfoSpec.NAME)
class HardwareInfoModule(reactContext: ReactApplicationContext) :
    NativeHardwareInfoSpec(reactContext) {

  // UI_HIDDEN is just Home. Even moving to the cached list can be routine.
  private val memoryCallbacks = object : ComponentCallbacks2 {
    override fun onConfigurationChanged(config: Configuration) = Unit
    override fun onLowMemory() = notifyPressure()

    override fun onTrimMemory(level: Int) {
      if (level >= ComponentCallbacks2.TRIM_MEMORY_BACKGROUND) {
        val info = ActivityManager.MemoryInfo()
        reactApplicationContext.getSystemService(ActivityManager::class.java).getMemoryInfo(info)
        if (info.lowMemory || level > ComponentCallbacks2.TRIM_MEMORY_BACKGROUND) notifyPressure()
      } else if (level in ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW until ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN) {
        notifyPressure()
      }
    }

    private fun notifyPressure() {
      if (reactApplicationContext.hasActiveReactInstance()) {
        reactApplicationContext.emitDeviceEvent("MimirMemoryPressure")
      }
    }
  }

  override fun initialize() {
    super.initialize()
    reactApplicationContext.registerComponentCallbacks(memoryCallbacks)
  }

  override fun invalidate() {
    reactApplicationContext.unregisterComponentCallbacks(memoryCallbacks)
    super.invalidate()
  }

  // The JNI implementation lives in jni/src/hardware_info.cpp; our
  // CMakeLists.txt links it into libappmodules.so, which SoLoader has
  // already mapped by the time this is called. No System.loadLibrary
  // needed.
  private external fun nativePurgeAll(): Boolean

  override fun getName(): String = NativeHardwareInfoSpec.NAME

  override fun getChipset(promise: Promise) {
    try {
      promise.resolve(readChipset())
    } catch (e: Exception) {
      promise.reject("ERROR", e.message)
    }
  }

  override fun getGPUInfo(promise: Promise) {
    try {
      val gpuInfo = Arguments.createMap()

      val (renderer, vendor, version) = readGlStrings()

      gpuInfo.putString("renderer", renderer)
      gpuInfo.putString("vendor", vendor)
      gpuInfo.putString("version", version)

      // Detect GPU type based on renderer string
      val rendererLower = renderer.lowercase()
      val hasAdreno = Pattern.compile("(adreno|qcom|qualcomm)").matcher(rendererLower).find()
      val hasMali = Pattern.compile("mali").matcher(rendererLower).find()
      val hasPowerVR = Pattern.compile("powervr").matcher(rendererLower).find()

      gpuInfo.putBoolean("hasAdreno", hasAdreno)
      gpuInfo.putBoolean("hasMali", hasMali)
      gpuInfo.putBoolean("hasPowerVR", hasPowerVR)

      // Note: OpenCL support requires Adreno GPU AND both i8mm and dotprod CPU features
      // This is a requirement from llama.rn builds
      // The actual check is done in JavaScript by combining GPU info with CPU info
      gpuInfo.putBoolean("supportsOpenCL", hasAdreno) // Partial check - CPU features checked separately

      // Determine GPU type string
      val gpuType = when {
        hasAdreno -> "Adreno (Qualcomm)"
        hasMali -> "Mali (ARM)"
        hasPowerVR -> "PowerVR (Imagination)"
        renderer.isNotEmpty() -> renderer
        else -> "Unknown"
      }
      gpuInfo.putString("gpuType", gpuType)

      promise.resolve(gpuInfo)
    } catch (e: Exception) {
      promise.reject("ERROR", e.message)
    }
  }

  override fun getCPUInfo(promise: Promise) {
    try {
      val cpuInfo = Arguments.createMap()
      cpuInfo.putInt("cores", Runtime.getRuntime().availableProcessors())

      val processors = Arguments.createArray()
      val features = mutableSetOf<String>()
      val cpuInfoFile = File("/proc/cpuinfo")

      if (cpuInfoFile.exists()) {
        val cpuInfoLines = cpuInfoFile.readLines()
        var currentProcessor = Arguments.createMap()
        var hasData = false

        for (line in cpuInfoLines) {
          if (line.isEmpty() && hasData) {
            processors.pushMap(currentProcessor)
            currentProcessor = Arguments.createMap()
            hasData = false
            continue
          }

          val parts = line.split(":")
          if (parts.size >= 2) {
            val key = parts[0].trim()
            val value = parts[1].trim()
            when (key) {
              "processor", "model name", "cpu MHz", "vendor_id" -> {
                currentProcessor.putString(key, value)
                hasData = true
              }
              "flags", "Features" -> {  // "flags" for x86, "Features" for ARM
                features.addAll(value.split(" ").filter { it.isNotEmpty() })
              }
            }
          }
        }

        if (hasData) {
          processors.pushMap(currentProcessor)
        }

        cpuInfo.putArray("processors", processors)

        // Convert features set to array
        val featuresArray = Arguments.createArray()
        features.forEach { featuresArray.pushString(it) }
        cpuInfo.putArray("features", featuresArray)

        // ML-related CPU features detection
        cpuInfo.putBoolean("hasFp16", features.any { it in setOf("fphp", "fp16") })
        cpuInfo.putBoolean("hasDotProd", features.any { it in setOf("dotprod", "asimddp") })
        cpuInfo.putBoolean("hasSve", features.any { it == "sve" })
        cpuInfo.putBoolean("hasI8mm", features.any { it == "i8mm" })
      }

      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        cpuInfo.putString("socModel", Build.SOC_MODEL)
      }

      // HARDWARE is a distinct classifier signal from SOC_MODEL; do not
      // coalesce them (getChipset hides one behind the other).
      Build.HARDWARE.takeUnless { it.isNullOrEmpty() }?.let {
        cpuInfo.putString("hardware", it)
      }

      val coreCount = Runtime.getRuntime().availableProcessors().coerceIn(1, 16)
      val maxFreqsKhz = readPerCoreInts(coreCount, "cpufreq/cpuinfo_max_freq")
      maxFreqsKhz?.maxOrNull()?.takeIf { it > 0 }?.let {
        cpuInfo.putInt("maxFreqMhz", it / 1000)
      }
      maxFreqsKhz?.let { cpuInfo.putArray("cpuMaxFreqsKhz", toWritableArray(it)) }
      readPerCoreInts(coreCount, "cpu_capacity")?.let {
        cpuInfo.putArray("cpuCapacities", toWritableArray(it))
      }

      promise.resolve(cpuInfo)
    } catch (e: Exception) {
      promise.reject("ERROR", e.message)
    }
  }

  override fun getAvailableMemory(promise: Promise) {
    try {
      // availMem is already in bytes
      promise.resolve(readMemoryInfo(reactApplicationContext).availMem.toDouble())
    } catch (e: Exception) {
      promise.reject("ERROR", e.message)
    }
  }

  override fun getMemoryInfo(promise: Promise) {
    try {
      val memInfo = readMemoryInfo(reactApplicationContext)
      val memAvailable = readMemAvailableBytes()
      val processRss = readVmRssKb() * 1024L
      promise.resolve(Arguments.createMap().apply {
        putDouble("totalBytes", memInfo.totalMem.toDouble())
        putDouble("availableBytes", memInfo.availMem.toDouble())
        putDouble("memAvailableBytes", memAvailable.toDouble())
        putDouble("lowMemThresholdBytes", memInfo.threshold.toDouble())
        putBoolean("lowMemory", memInfo.lowMemory)
        putDouble("processRssBytes", processRss.toDouble())
      })
    } catch (e: Exception) {
      promise.reject("ERROR", e.message)
    }
  }

  // Best-effort: a failing JNI/symbol-resolution path still resolves
  // with purged=false rather than rejecting, so callers don't have to
  // handle platform-availability cases themselves.
  override fun purgeNativeAllocator(promise: Promise) {
    try {
      val rssBefore = readVmRssKb()
      val purged = try {
        nativePurgeAll()
      } catch (_: Throwable) {
        // UnsatisfiedLinkError on a build where libappmodules lacks
        // the symbol; report purged=false and let the caller continue.
        false
      }
      val rssAfter = readVmRssKb()
      promise.resolve(Arguments.createMap().apply {
        putBoolean("purged", purged)
        // RN bridge has no long; doubles round-trip cleanly to JS number.
        putDouble("rss_kb_before", rssBefore.toDouble())
        putDouble("rss_kb_after", rssAfter.toDouble())
      })
    } catch (e: Exception) {
      promise.reject("ERROR", e.message)
    }
  }

  // One value per core from /sys/devices/system/cpu/cpu<N>/<node>; 0 where
  // the node is missing (an offline core) or does not parse.
  private fun readPerCoreInts(coreCount: Int, node: String): List<Int>? {
    return try {
      (0 until coreCount).map { core ->
        File("/sys/devices/system/cpu/cpu$core/$node")
          .takeIf { it.exists() }
          ?.readText()?.trim()?.toIntOrNull()
          ?: 0
      }
    } catch (e: Throwable) {
      null
    }
  }

  private fun toWritableArray(values: List<Int>): WritableArray =
    Arguments.createArray().apply { values.forEach { pushInt(it) } }

  private fun readVmRssKb(): Long {
    return try {
      File("/proc/self/status").bufferedReader().useLines { lines ->
        parseProcStatusVmRssKb(lines)
      }
    } catch (e: Throwable) {
      0L
    }
  }

  override fun getWifiIPv4(promise: Promise) {
    try {
      val connectivity = reactApplicationContext
        .getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
      @Suppress("DEPRECATION")
      val networks = connectivity.allNetworks
      val address = networks
        .filter { network ->
          val capabilities = connectivity.getNetworkCapabilities(network)
          capabilities != null &&
            capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) &&
            !capabilities.hasTransport(NetworkCapabilities.TRANSPORT_VPN)
        }
        .flatMap { connectivity.getLinkProperties(it)?.linkAddresses.orEmpty() }
        .map { it.address }
        .firstOrNull {
          it is Inet4Address && !it.isLoopbackAddress && !it.isLinkLocalAddress
        }
      promise.resolve(address?.hostAddress)
    } catch (e: Exception) {
      promise.reject("ERROR", e.message)
    }
  }

  override fun writeMemorySnapshot(label: String, promise: Promise) {
    try {
      // Collect memory metrics
      val pssKb = Debug.getPss()
      val nativeHeap = Debug.getNativeHeapAllocatedSize()
      val activityManager = reactApplicationContext
          .getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
      val memInfo = ActivityManager.MemoryInfo()
      activityManager.getMemoryInfo(memInfo)

      val snapshot = JSONObject().apply {
        put("label", label)
        put("timestamp", java.time.Instant.now().toString())
        put("native", JSONObject().apply {
          put("pss_total", pssKb * 1024.0)
          put("native_heap_allocated", nativeHeap.toDouble())
          put("available_memory", memInfo.availMem.toDouble())
        })
      }

      // Write to external files dir so adb pull works without root on real devices
      val dir = reactApplicationContext.getExternalFilesDir(null) ?: reactApplicationContext.filesDir
      val file = File(dir, "memory-snapshots.json")
      val snapshots = if (file.exists()) {
        JSONArray(file.readText())
      } else {
        JSONArray()
      }
      snapshots.put(snapshot)
      file.writeText(snapshots.toString(2))

      promise.resolve(Arguments.createMap().apply {
        putString("label", label)
        putString("status", "written")
      })
    } catch (e: Exception) {
      promise.reject("ERROR", e.message)
    }
  }

  // Shared with the capability probe (capability/ProbeRunner.kt), which runs
  // in its own process without a React context.
  companion object {
    /** SOC_MODEL on Android 12+ (more specific), else HARDWARE, else BOARD. */
    fun readChipset(): String =
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        Build.SOC_MODEL.takeUnless { it.isNullOrEmpty() }
          ?: Build.HARDWARE.takeUnless { it.isNullOrEmpty() }
          ?: Build.BOARD
      } else {
        Build.HARDWARE.takeUnless { it.isNullOrEmpty() } ?: Build.BOARD
      }

    /**
     * The system memory picture: `availMem`, plus `totalMem` and `threshold`
     * (the low-memory line) for the capability probe.
     */
    fun readMemoryInfo(context: Context): ActivityManager.MemoryInfo {
      val activityManager =
        context.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
      return ActivityManager.MemoryInfo().also { activityManager.getMemoryInfo(it) }
    }

    /** Parse `MemAvailable: <n> kB` from `/proc/meminfo` lines into bytes; 0 when absent. */
    fun parseProcMemInfoAvailableBytes(lines: Sequence<String>): Long {
      for (line in lines) {
        if (line.startsWith("MemAvailable:")) {
          val kb = line.substringAfter("MemAvailable:").trim().substringBefore(" ").toLongOrNull()
          if (kb != null && kb > 0L) {
            return kb * 1024L
          }
        }
      }
      return 0L
    }

    /** Parse `VmRSS: <n> kB` from `/proc/self/status` lines into KiB; 0 when absent. */
    fun parseProcStatusVmRssKb(lines: Sequence<String>): Long {
      for (line in lines) {
        if (line.startsWith("VmRSS:")) {
          val kb = line.substringAfter("VmRSS:").trim().substringBefore(" ").toLongOrNull()
          if (kb != null && kb >= 0L) {
            return kb
          }
        }
      }
      return 0L
    }

    fun readMemAvailableBytes(): Long {
      return try {
        File("/proc/meminfo").bufferedReader().useLines { lines ->
          parseProcMemInfoAvailableBytes(lines)
        }
      } catch (_: Throwable) {
        0L
      }
    }

    /** GL renderer, vendor and version from a 1x1 pbuffer; empty when unavailable. */
    fun readGlStrings(): Triple<String, String, String> {
      var renderer = ""
      var vendor = ""
      var version = ""

      try {
        val egl = EGLContext.getEGL() as EGL10
        val display = egl.eglGetDisplay(EGL10.EGL_DEFAULT_DISPLAY)

        if (display != EGL10.EGL_NO_DISPLAY) {
          val version_array = IntArray(2)
          egl.eglInitialize(display, version_array)

          val configsCount = IntArray(1)
          val configs = arrayOfNulls<EGLConfig>(1)
          val configSpec = intArrayOf(
            EGL10.EGL_RENDERABLE_TYPE, 4,
            EGL10.EGL_NONE
          )

          egl.eglChooseConfig(display, configSpec, configs, 1, configsCount)

          if (configsCount[0] > 0) {
            val context = egl.eglCreateContext(
              display,
              configs[0],
              EGL10.EGL_NO_CONTEXT,
              intArrayOf(0x3098, 2, EGL10.EGL_NONE)
            )

            if (context != null && context != EGL10.EGL_NO_CONTEXT) {
              val surfaceAttribs = intArrayOf(
                EGL10.EGL_WIDTH, 1,
                EGL10.EGL_HEIGHT, 1,
                EGL10.EGL_NONE
              )
              val surface = egl.eglCreatePbufferSurface(display, configs[0], surfaceAttribs)

              if (surface != null && surface != EGL10.EGL_NO_SURFACE) {
                egl.eglMakeCurrent(display, surface, surface, context)

                renderer = GLES20.glGetString(GLES20.GL_RENDERER) ?: ""
                vendor = GLES20.glGetString(GLES20.GL_VENDOR) ?: ""
                version = GLES20.glGetString(GLES20.GL_VERSION) ?: ""

                egl.eglMakeCurrent(display, EGL10.EGL_NO_SURFACE, EGL10.EGL_NO_SURFACE, EGL10.EGL_NO_CONTEXT)
                egl.eglDestroySurface(display, surface)
              }
              egl.eglDestroyContext(display, context)
            }
          }
          egl.eglTerminate(display)
        }
      } catch (e: Exception) {
        // Fallback: GPU info not available
      }

      return Triple(renderer, vendor, version)
    }
  }
}
