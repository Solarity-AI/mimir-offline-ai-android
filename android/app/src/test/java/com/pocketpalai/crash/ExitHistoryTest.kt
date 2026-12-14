package com.pocketpal.crash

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
}
