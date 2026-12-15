package com.pocketpal.crash

/**
 * One process exit, copied out of `ApplicationExitInfo` so the selection
 * logic runs on the plain JVM.
 */
data class ExitRecord(
    val processName: String?,
    val reason: Int,
    val importance: Int,
    val status: Int,
    val timestamp: Long,
    val description: String?,
)

/**
 * Reads the app's last process exits. `ActivityManager.getHistoricalProcessExitReasons`
 * exists from Android 11 (API 30); below that there is no history and the load
 * sentinel works from its file alone.
 */
object ExitHistory {
  const val MIN_SDK = 30

  /** How many records to ask the system for before keeping the main process's. */
  const val FETCH_LIMIT = 16

  /**
   * The newest [maxCount] exits of the main process (named [packageName]),
   * newest first; other processes (a probe or service process) are never
   * blamed for a load. Null when [sdkInt] has no exit history or the read
   * fails. [fetch] is only called on API 30+.
   */
  fun read(
      sdkInt: Int,
      packageName: String,
      maxCount: Int,
      fetch: (limit: Int) -> List<ExitRecord>,
  ): List<ExitRecord>? {
    if (sdkInt < MIN_SDK) return null
    val records = try {
      fetch(FETCH_LIMIT)
    } catch (e: Exception) {
      return null
    }
    return records
        .filter { it.processName == packageName }
        .sortedByDescending { it.timestamp }
        .take(maxCount.coerceIn(0, FETCH_LIMIT))
  }
}
