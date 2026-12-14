package com.pocketpal.download

import okhttp3.HttpUrl
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.io.RandomAccessFile
import java.security.MessageDigest
import java.util.Locale

/**
 * Pure checks a download passes before it starts writing and before its file
 * becomes loadable. Kept free of Android and engine state so they run as plain JVM tests.
 */
object DownloadChecks {
    /** Fixed free-space headroom on top of the remaining bytes. */
    const val HEADROOM_BYTES = 500L * 1024 * 1024
    private const val MODEL_SUFFIX = ".gguf"
    private val MODEL_MAGIC = "GGUF".toByteArray(Charsets.US_ASCII)
    private val SHA256_HEX = Regex("[0-9a-f]{64}")
    private const val HASH_BUFFER_SIZE = 1024 * 1024
    private const val BYTES_PER_MB = 1024L * 1024

    /** Free bytes needed to write [remainingBytes] more: the bytes, plus 5% of them, plus 500 MB. */
    fun requiredFreeBytes(remainingBytes: Long): Long {
        val remaining = remainingBytes.coerceAtLeast(0)
        return remaining + (remaining + 19) / 20 + HEADROOM_BYTES
    }

    /** The error to fail with when [freeBytes] cannot hold [remainingBytes] more, or null when it fits. */
    fun noSpaceError(remainingBytes: Long, freeBytes: Long): String? {
        val required = requiredFreeBytes(remainingBytes)
        if (freeBytes >= required) return null
        return "$NO_SPACE_ERROR_PREFIX: needs ${ceilMb(required)} MB, ${freeBytes.coerceAtLeast(0) / BYTES_PER_MB} MB free"
    }

    const val NO_SPACE_ERROR_PREFIX = "Not enough free space for the download"

    /**
     * A SHA-256 as 64 lowercase hex characters, or null when [value] is not one.
     * Accepts the quoted ETag form and a `sha256:` prefix, as Hugging Face and Git LFS write it.
     */
    fun normalizeSha256(value: String?): String? =
        value?.trim()
            ?.removePrefix("W/")
            ?.removeSurrounding("\"")
            ?.removePrefix("sha256:")
            ?.lowercase(Locale.ROOT)
            ?.takeIf { SHA256_HEX.matches(it) }

    /**
     * True when a redirect for [url] may name the file's SHA-256 in `x-linked-etag`: only
     * huggingface.co itself over https. A mirror's header never sets or replaces the expected
     * hash, so a hash pinned from the official API stays the one the file must match.
     */
    fun isHashAuthority(url: HttpUrl): Boolean = url.isHttps && url.host == HF_HOST

    private const val HF_HOST = "huggingface.co"

    fun isModelFile(name: String): Boolean = name.endsWith(MODEL_SUFFIX, ignoreCase = true)

    fun hasModelMagic(head: ByteArray): Boolean =
        head.size >= MODEL_MAGIC.size && head.copyOf(MODEL_MAGIC.size).contentEquals(MODEL_MAGIC)

    /** True when [file] starts with the GGUF magic; false for a shorter or unreadable file. */
    fun startsWithModelMagic(file: File): Boolean =
        try {
            val head = ByteArray(MODEL_MAGIC.size)
            RandomAccessFile(file, "r").use { it.readFully(head) }
            hasModelMagic(head)
        } catch (_: IOException) {
            false
        }

    /** Lowercase hex SHA-256 of [input], or null when [stopped] turned true before the end. */
    fun sha256(input: InputStream, stopped: () -> Boolean = { false }): String? {
        val digest = MessageDigest.getInstance("SHA-256")
        val buffer = ByteArray(HASH_BUFFER_SIZE)
        while (true) {
            if (stopped()) return null
            val read = input.read(buffer)
            if (read < 0) break
            digest.update(buffer, 0, read)
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    fun sha256(file: File, stopped: () -> Boolean = { false }): String? =
        file.inputStream().use { sha256(it, stopped) }

    /** Usable bytes on the volume that holds [file], read from its nearest existing folder. */
    fun usableSpace(file: File): Long {
        var dir: File? = file.absoluteFile.parentFile
        while (dir != null && !dir.exists()) dir = dir.parentFile
        return dir?.usableSpace ?: 0
    }

    private fun ceilMb(bytes: Long) = (bytes + BYTES_PER_MB - 1) / BYTES_PER_MB
}
