package com.pocketpal.modelfolder

import java.io.File
import java.io.InputStream
import java.security.MessageDigest

val GGUF_HEAD = "GGUF".toByteArray(Charsets.US_ASCII)

/** Model-like bytes: the GGUF magic, then a pattern that differs per [seed]. */
fun modelBytes(size: Int = 200_000, seed: Int = 1): ByteArray =
    ByteArray(size) { ((it * seed) % 251).toByte() }.also { GGUF_HEAD.copyInto(it) }

fun sha(bytes: ByteArray): String =
    MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

fun sidecarJson(sizeBytes: Long?, sha256: String?): String =
    buildString {
        append("{\"format\":\"mimir-model-sidecar\",\"version\":1")
        if (sizeBytes != null) append(",\"sizeBytes\":$sizeBytes")
        if (sha256 != null) append(",\"sha256\":\"$sha256\"")
        append("}")
    }

/** A file the app reads through a folder grant, backed by a plain file for the test. */
class FakeForeign(private val file: File, private val deletable: Boolean = true) : ForeignFile {
    override val name: String get() = file.name
    override val length: Long get() = file.length()
    override fun open(): InputStream = file.inputStream()
    override fun delete(): Boolean = deletable && file.delete()
}
