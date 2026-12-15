package com.pocketpal.download

import okhttp3.HttpUrl.Companion.toHttpUrl
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.ByteArrayInputStream
import java.io.File
import java.security.MessageDigest

class DownloadChecksTest {
    @get:Rule
    val tmp = TemporaryFolder()

    private fun file(bytes: ByteArray) = tmp.newFile().also { it.writeBytes(bytes) }

    @Test
    fun onlyHttpsHuggingFaceIsAHashAuthority() {
        assertTrue(DownloadChecks.isHashAuthority("https://huggingface.co/org/repo/resolve/main/m.gguf".toHttpUrl()))
        assertTrue(DownloadChecks.isHashAuthority("https://HuggingFace.co/org/repo".toHttpUrl()))
        assertFalse(DownloadChecks.isHashAuthority("http://huggingface.co/org/repo".toHttpUrl()))
        assertFalse(DownloadChecks.isHashAuthority("https://hf-mirror.example/org/repo".toHttpUrl()))
        assertFalse(DownloadChecks.isHashAuthority("https://huggingface.co.mirror.example/org/repo".toHttpUrl()))
        assertFalse(DownloadChecks.isHashAuthority("https://mirror.example/huggingface.co/org/repo".toHttpUrl()))
        assertFalse(DownloadChecks.isHashAuthority("https://cas-bridge.xethub.hf.co/x".toHttpUrl()))
        assertFalse(DownloadChecks.isHashAuthority("https://localhost:8443/model.gguf".toHttpUrl()))
    }

    @Test
    fun requiredFreeBytesAddsFivePercentAndFiveHundredMegabytes() {
        assertEquals(MB_500, DownloadChecks.requiredFreeBytes(0))
        assertEquals(2_000L + 100 + MB_500, DownloadChecks.requiredFreeBytes(2_000))
        // 5% of 4 GiB is 214,748,364.8 bytes, rounded up.
        assertEquals(GB_4 + 214_748_365L + MB_500, DownloadChecks.requiredFreeBytes(GB_4))
    }

    @Test
    fun requiredFreeBytesRoundsTheFivePercentUp() {
        assertEquals(1L + 1 + MB_500, DownloadChecks.requiredFreeBytes(1))
        assertEquals(21L + 2 + MB_500, DownloadChecks.requiredFreeBytes(21))
    }

    @Test
    fun requiredFreeBytesTreatsNegativeRemainingAsNothingLeft() {
        assertEquals(MB_500, DownloadChecks.requiredFreeBytes(-5))
    }

    @Test
    fun exactlyEnoughFreeSpacePasses() {
        assertNull(DownloadChecks.noSpaceError(GB_4, DownloadChecks.requiredFreeBytes(GB_4)))
    }

    @Test
    fun oneByteShortOfTheHeadroomFailsWithTheNeededAndFreeMegabytes() {
        val remaining = 1_000L * MB
        val required = DownloadChecks.requiredFreeBytes(remaining)

        val error = DownloadChecks.noSpaceError(remaining, required - 1)!!

        assertTrue(error.startsWith(DownloadChecks.NO_SPACE_ERROR_PREFIX))
        assertEquals("${DownloadChecks.NO_SPACE_ERROR_PREFIX}: needs 1550 MB, 1549 MB free", error)
    }

    @Test
    fun aDiskThatOnlyFitsTheBytesWithoutHeadroomFails() {
        assertTrue(DownloadChecks.noSpaceError(GB_4, GB_4) != null)
    }

    @Test
    fun normalizeSha256AcceptsTheFormsHuggingFaceWrites() {
        assertEquals(HASH, DownloadChecks.normalizeSha256(HASH))
        assertEquals(HASH, DownloadChecks.normalizeSha256(HASH.uppercase()))
        assertEquals(HASH, DownloadChecks.normalizeSha256("\"$HASH\""))
        assertEquals(HASH, DownloadChecks.normalizeSha256("sha256:$HASH"))
        assertEquals(HASH, DownloadChecks.normalizeSha256("  $HASH\n"))
    }

    @Test
    fun normalizeSha256RejectsAnythingElse() {
        assertNull(DownloadChecks.normalizeSha256(null))
        assertNull(DownloadChecks.normalizeSha256(""))
        assertNull(DownloadChecks.normalizeSha256(HASH.dropLast(1)))
        assertNull(DownloadChecks.normalizeSha256(HASH + "0"))
        assertNull(DownloadChecks.normalizeSha256(HASH.replaceFirst('a', 'g')))
        assertNull(DownloadChecks.normalizeSha256("\"etag-1\""))
        assertNull(DownloadChecks.normalizeSha256("0123456789abcdef0123456789abcdef01234567"))
    }

    @Test
    fun modelMagicIsTheFirstFourBytes() {
        assertTrue(DownloadChecks.hasModelMagic("GGUF".toByteArray()))
        assertTrue(DownloadChecks.hasModelMagic("GGUF\u0003\u0000".toByteArray()))
        assertFalse(DownloadChecks.hasModelMagic("<!DOCTYPE html>".toByteArray()))
        assertFalse(DownloadChecks.hasModelMagic("gguf".toByteArray()))
        assertFalse(DownloadChecks.hasModelMagic("GGU".toByteArray()))
        assertFalse(DownloadChecks.hasModelMagic(ByteArray(0)))
    }

    @Test
    fun fileMagicRejectsHtmlShortMissingAndOtherFiles() {
        assertTrue(DownloadChecks.startsWithModelMagic(file("GGUF rest of the model".toByteArray())))
        assertFalse(DownloadChecks.startsWithModelMagic(file("<html><body>Blocked</body></html>".toByteArray())))
        assertFalse(DownloadChecks.startsWithModelMagic(file("{\"error\":\"denied\"}".toByteArray())))
        assertFalse(DownloadChecks.startsWithModelMagic(file("GG".toByteArray())))
        assertFalse(DownloadChecks.startsWithModelMagic(file(ByteArray(0))))
        assertFalse(DownloadChecks.startsWithModelMagic(File(tmp.root, "missing.gguf")))
    }

    @Test
    fun onlyGgufNamesAreModelFiles() {
        assertTrue(DownloadChecks.isModelFile("model.gguf"))
        assertTrue(DownloadChecks.isModelFile("Model.GGUF"))
        assertFalse(DownloadChecks.isModelFile("model.bin"))
        assertFalse(DownloadChecks.isModelFile("model.gguf.part"))
    }

    @Test
    fun sha256MatchesKnownVectors() {
        assertEquals(
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
            DownloadChecks.sha256(ByteArrayInputStream("abc".toByteArray())),
        )
        assertEquals(
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
            DownloadChecks.sha256(ByteArrayInputStream(ByteArray(0))),
        )
    }

    @Test
    fun sha256OfAFileLargerThanTheBufferMatchesAOneShotDigest() {
        val bytes = ByteArray(2_500_000) { (it * 31 % 253).toByte() }

        assertEquals(oneShot(bytes), DownloadChecks.sha256(file(bytes)))
    }

    @Test
    fun aWrongHashIsTold() {
        val bytes = ByteArray(10_000) { it.toByte() }
        val corrupted = bytes.copyOf().also { it[5_000] = (it[5_000] + 1).toByte() }

        assertTrue(DownloadChecks.sha256(file(corrupted)) != oneShot(bytes))
    }

    @Test
    fun sha256StopsWhenAskedAndReturnsNoHash() {
        var reads = 0
        val stream = object : java.io.InputStream() {
            override fun read() = 0
            override fun read(b: ByteArray, off: Int, len: Int): Int {
                reads++
                return len
            }
        }

        assertNull(DownloadChecks.sha256(stream) { reads >= 3 })
        assertEquals(3, reads)
    }

    @Test
    fun usableSpaceReadsTheNearestExistingFolder() {
        val notYetCreated = File(tmp.root, "models/author/repo/model.gguf.part")

        assertTrue(DownloadChecks.usableSpace(notYetCreated) > 0)
    }

    private fun oneShot(bytes: ByteArray) =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

    private companion object {
        const val MB = 1024L * 1024
        const val MB_500 = 500L * MB
        const val GB_4 = 4L * 1024 * MB
        const val HASH = "74a4da8c9fdbcd15bd1f6d01d621410d31c6fc00986f5eb687824e7b93d7a9db"
    }
}
