package com.pocketpal.capability

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class HtpSkeletonTest {
  /** The first bytes of a skeleton as llama.rn ships it: ELF32 LE, QDSP6, e_flags = arch. */
  private fun header(arch: Int, machine: Int = HtpSkeleton.EM_QDSP6, elfClass: Int = 1): ByteArray {
    val bytes = ByteArray(HtpSkeleton.HEADER_BYTES)
    bytes[0] = 0x7f
    bytes[1] = 'E'.code.toByte()
    bytes[2] = 'L'.code.toByte()
    bytes[3] = 'F'.code.toByte()
    bytes[4] = elfClass.toByte()
    bytes[5] = 1 // little endian
    bytes[0x12] = (machine and 0xff).toByte()
    bytes[0x13] = (machine shr 8).toByte()
    bytes[0x24] = arch.toByte()
    return bytes
  }

  @Test
  fun archVersionsDecodeFromHexDigits() {
    assertEquals(73, HtpSkeleton.decodeArch(0x73))
    assertEquals(79, HtpSkeleton.decodeArch(0x79))
    assertEquals(81, HtpSkeleton.decodeArch(0x81))
    // Only the low byte counts, as in ggml-hexagon.
    assertEquals(75, HtpSkeleton.decodeArch(0x1234_0075))
    assertNull(HtpSkeleton.decodeArch(0))
    assertNull(HtpSkeleton.decodeArch(0x7a))
  }

  @Test
  fun knownSnapdragonsMapToTheirArch() {
    assertEquals(79, HtpSkeleton.archForSoc("SM8750"))
    assertEquals(79, HtpSkeleton.archForSoc(" sm8750-ac "))
    assertEquals(75, HtpSkeleton.archForSoc("SM8650"))
    assertNull(HtpSkeleton.archForSoc("Tensor G4"))
    assertNull(HtpSkeleton.archForSoc(null))
  }

  @Test
  fun aSkeletonHeaderGivesItsArch() {
    assertEquals(79, HtpSkeleton.headerArch(header(0x79)))
    assertNull(HtpSkeleton.headerArch(header(0x79, machine = 183))) // aarch64
    assertNull(HtpSkeleton.headerArch(header(0x79, elfClass = 2))) // 64-bit
    assertNull(HtpSkeleton.headerArch(ByteArray(8)))
    assertNull(HtpSkeleton.headerArch(null))
  }

  @Test
  fun theDspArchWinsAndItsSkeletonIsChecked() {
    val asked = mutableListOf<String>()
    val facts = HtpSkeleton.check(
        mapOf("htp.archVer" to 0x79.toString(), "htp.archVerErr" to "0"),
        soc = "SM8650",
    ) { path ->
      asked += path
      header(0x79)
    }

    assertEquals(listOf("ggml-hexagon/libggml-htp-v79.so"), asked)
    assertEquals("dsp", facts["htp.archSource"])
    assertEquals("79", facts["htp.arch"])
    assertEquals("libggml-htp-v79.so", facts["htp.skeleton"])
    assertEquals("1", facts["htp.skeletonOk"])
    assertNull(facts["htp.skeletonError"])
  }

  @Test
  fun withoutADspAnswerTheSocTableIsUsed() {
    val facts = HtpSkeleton.check(mapOf("htp.archVerErr" to "-1"), soc = "SM8750") { header(0x79) }

    assertEquals("soc", facts["htp.archSource"])
    assertEquals("79", facts["htp.arch"])
    assertEquals("1", facts["htp.skeletonOk"])
  }

  @Test
  fun anUnknownArchStopsBeforeReadingAnything() {
    val facts = HtpSkeleton.check(emptyMap(), soc = "Exynos 2500") { error("must not read") }

    assertEquals(mapOf("htp.archSource" to "none"), facts)
  }

  @Test
  fun anArchWithoutAPackagedSkeletonSaysSo() {
    val facts = HtpSkeleton.check(
        mapOf("htp.archVer" to 0x69.toString(), "htp.archVerErr" to "0"),
        soc = null,
    ) { error("must not read") }

    assertEquals("69", facts["htp.arch"])
    assertEquals("none", facts["htp.skeleton"])
  }

  @Test
  fun aMissingOrWrongSkeletonIsNotOk() {
    val dsp = mapOf("htp.archVer" to 0x75.toString(), "htp.archVerErr" to "0")

    val missing = HtpSkeleton.check(dsp, null) { null }
    assertEquals("0", missing["htp.skeletonOk"])
    assertEquals("missing", missing["htp.skeletonError"])

    val wrong = HtpSkeleton.check(dsp, null) { header(0x73) }
    assertEquals("0", wrong["htp.skeletonOk"])
    assertEquals("header-mismatch", wrong["htp.skeletonError"])

    val throws = HtpSkeleton.check(dsp, null) { throw java.io.IOException("gone") }
    assertEquals("missing", throws["htp.skeletonError"])
  }
}
