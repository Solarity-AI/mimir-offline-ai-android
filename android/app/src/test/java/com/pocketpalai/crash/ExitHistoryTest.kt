package com.pocketpal.crash

import android.app.ActivityManager.RunningAppProcessInfo
import android.app.ApplicationExitInfo
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test

class ExitHistoryTest {
    private val app = "com.example.app"

    private fun exit(
        at: Long,
        process: String? = app,
        reason: Int = 5,
    ) = ExitRecord(process, reason, importance = 100, status = 11, timestamp = at, description = "crash")

    @Test
    fun belowAndroid11ThereIsNoHistoryAndTheSystemIsNotAsked() {
        var asked = false
        for (sdk in listOf(24, 28, 29)) {
            val result = ExitHistory.read(sdk, app, 5) {
                asked = true
                listOf(exit(1))
            }
            assertNull("sdk $sdk", result)
        }
        assertFalse(asked)
    }

    @Test
    fun fromAndroid11ItAsksForTheFetchLimit() {
        var limit = -1
        val result = ExitHistory.read(30, app, 5) {
            limit = it
            emptyList()
        }
        assertEquals(ExitHistory.FETCH_LIMIT, limit)
        assertEquals(emptyList<ExitRecord>(), result)
    }

    @Test
    fun keepsOnlyTheMainProcessNewestFirst() {
        val result = ExitHistory.read(34, app, 5) {
            listOf(
                exit(10),
                exit(30, process = "$app:probe"),
                exit(20),
                exit(40, process = null),
            )
        }
        assertEquals(listOf(20L, 10L), result!!.map { it.timestamp })
    }

    @Test
    fun capsTheCountAndCopiesEveryField() {
        val result = ExitHistory.read(35, app, 2) {
            listOf(exit(1, reason = 3), exit(3, reason = 10), exit(2, reason = 4))
        }!!
        assertEquals(listOf(3L, 2L), result.map { it.timestamp })
        assertEquals(ExitRecord(app, 10, 100, 11, 3, "crash"), result[0])
        assertEquals(emptyList<ExitRecord>(), ExitHistory.read(35, app, 0) { listOf(exit(1)) })
    }

    @Test
    fun aFailedReadMeansNoHistory() {
        val result = ExitHistory.read(30, app, 5) { throw SecurityException("denied") }
        assertNull(result)
    }

    /** The JS side (src/services/capability/sentinel.ts) hard-codes these numbers. */
    @Test
    fun exitReasonNumbersMatchTheJsTable() {
        val js = mapOf(
            "UNKNOWN" to (0 to ApplicationExitInfo.REASON_UNKNOWN),
            "EXIT_SELF" to (1 to ApplicationExitInfo.REASON_EXIT_SELF),
            "SIGNALED" to (2 to ApplicationExitInfo.REASON_SIGNALED),
            "LOW_MEMORY" to (3 to ApplicationExitInfo.REASON_LOW_MEMORY),
            "CRASH" to (4 to ApplicationExitInfo.REASON_CRASH),
            "CRASH_NATIVE" to (5 to ApplicationExitInfo.REASON_CRASH_NATIVE),
            "ANR" to (6 to ApplicationExitInfo.REASON_ANR),
            "INITIALIZATION_FAILURE" to (7 to ApplicationExitInfo.REASON_INITIALIZATION_FAILURE),
            "PERMISSION_CHANGE" to (8 to ApplicationExitInfo.REASON_PERMISSION_CHANGE),
            "EXCESSIVE_RESOURCE_USAGE" to (9 to ApplicationExitInfo.REASON_EXCESSIVE_RESOURCE_USAGE),
            "USER_REQUESTED" to (10 to ApplicationExitInfo.REASON_USER_REQUESTED),
            "USER_STOPPED" to (11 to ApplicationExitInfo.REASON_USER_STOPPED),
            "DEPENDENCY_DIED" to (12 to ApplicationExitInfo.REASON_DEPENDENCY_DIED),
            "OTHER" to (13 to ApplicationExitInfo.REASON_OTHER),
            "FREEZER" to (14 to ApplicationExitInfo.REASON_FREEZER),
            "PACKAGE_STATE_CHANGE" to (15 to ApplicationExitInfo.REASON_PACKAGE_STATE_CHANGE),
            "PACKAGE_UPDATED" to (16 to ApplicationExitInfo.REASON_PACKAGE_UPDATED),
        )
        for ((name, pair) in js) {
            assertEquals(name, pair.second, pair.first)
        }
        assertEquals(200, RunningAppProcessInfo.IMPORTANCE_VISIBLE)
    }
}
