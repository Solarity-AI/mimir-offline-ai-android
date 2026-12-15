package com.pocketpal.modelfolder

import com.pocketpal.download.DownloadChecks
import java.io.File

/** Remembers a file's SHA-256 by path, size and modified time, so a rescan hashes each file once. */
interface HashCache {
    fun get(key: String): String?
    fun put(key: String, sha256: String)

    companion object {
        fun keyFor(file: File): String = "${file.path}|${file.length()}|${file.lastModified()}"
    }
}

class MemoryHashCache : HashCache {
    private val values = mutableMapOf<String, String>()
    override fun get(key: String): String? = values[key]
    override fun put(key: String, sha256: String) {
        values[key] = sha256
    }
}

/**
 * Decides whether a model file in the folder may be listed and loaded:
 * GGUF magic, the sidecar's size, and its SHA-256 when [fullCheck] is on or the hash is cached.
 */
class ModelValidator(
    private val cache: HashCache,
    private val hash: (File) -> String? = { DownloadChecks.sha256(it) },
) {
    enum class Status(val code: String) {
        OK("ok"),
        UNREADABLE("unreadable"),
        NOT_MODEL("not-model"),
        SIZE_MISMATCH("size-mismatch"),
        HASH_MISMATCH("hash-mismatch"),
    }

    data class Result(val status: Status, val sha256: String? = null, val hashChecked: Boolean = false)

    fun validate(file: File, fullCheck: Boolean): Result {
        if (!ModelFolderFiles.canOpen(file)) return Result(Status.UNREADABLE)
        if (!DownloadChecks.startsWithModelMagic(file)) return Result(Status.NOT_MODEL)
        val sidecar = ModelSidecar.read(ModelFolderFiles.sidecarFor(file))
        val expectedSize = sidecar?.sizeBytes
        if (expectedSize != null && expectedSize != file.length()) return Result(Status.SIZE_MISMATCH)
        val expected = sidecar?.sha256 ?: return Result(Status.OK)
        val key = HashCache.keyFor(file)
        val cached = cache.get(key)
        val computed = if (cached == null && fullCheck) hash(file)?.also { cache.put(key, it) } else null
        val actual = cached ?: computed ?: return Result(Status.OK, expected)
        return if (actual == expected) {
            Result(Status.OK, actual, hashChecked = true)
        } else {
            Result(Status.HASH_MISMATCH, actual, hashChecked = true)
        }
    }
}
