package com.pocketpal

import org.junit.Assert.assertEquals
import org.junit.Test

class HardwareInfoModuleTest {
    @Test
    fun parsesProcMemInfoAvailableBytes() {
        val sample = sequenceOf(
            "MemTotal:       11379720 kB",
            "MemFree:          312400 kB",
            "MemAvailable:    4312000 kB",
            "Buffers:           12340 kB",
        )
        assertEquals(4_312_000L * 1024L, HardwareInfoModule.parseProcMemInfoAvailableBytes(sample))
    }

    @Test
    fun returnsZeroWhenMemAvailableMissingOrMalformed() {
        assertEquals(0L, HardwareInfoModule.parseProcMemInfoAvailableBytes(sequenceOf("MemTotal: 8000000 kB")))
        assertEquals(0L, HardwareInfoModule.parseProcMemInfoAvailableBytes(sequenceOf("MemAvailable: invalid kB")))
        assertEquals(0L, HardwareInfoModule.parseProcMemInfoAvailableBytes(sequenceOf("MemAvailable: 0 kB")))
    }

    @Test
    fun parsesProcStatusVmRssKb() {
        val sample = sequenceOf(
            "Name:\tmimir",
            "VmPeak:\t 9876540 kB",
            "VmRSS:\t  456789 kB",
            "RssAnon:\t  123456 kB",
        )
        assertEquals(456_789L, HardwareInfoModule.parseProcStatusVmRssKb(sample))
    }

    @Test
    fun returnsZeroWhenVmRssMissingOrMalformed() {
        assertEquals(0L, HardwareInfoModule.parseProcStatusVmRssKb(sequenceOf("Name:\tmimir")))
        assertEquals(0L, HardwareInfoModule.parseProcStatusVmRssKb(sequenceOf("VmRSS:\tnotanumber kB")))
    }
}
