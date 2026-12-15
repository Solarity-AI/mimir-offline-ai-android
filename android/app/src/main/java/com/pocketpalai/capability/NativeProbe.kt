package com.pocketpal.capability

/**
 * JNI entry points of jni/src/capability_probe.cpp (libcapprobe.so). Called
 * only inside the `:capprobe` process, after [load].
 */
object NativeProbe {
  private const val LIBRARY = "capprobe"

  /** False when the library is missing (an x86_64 build without it, say). */
  fun load(): Boolean = try {
    System.loadLibrary(LIBRARY)
    true
  } catch (_: Throwable) {
    false
  }

  /** `opencl.*` lines: dlopen, platform and device facts, probe kernel builds. */
  external fun openCl(): String

  /** `htp.*` lines: FastRPC library and the CDSP's capabilities (detect only). */
  external fun htp(): String

  /** Aborts the process: the debug-only stand-in for a driver crash. */
  external fun crashForTest()
}
