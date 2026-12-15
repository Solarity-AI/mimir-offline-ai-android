package com.pocketpal.modelfolder

import com.pocketpal.download.DownloadChecks
import com.pocketpal.download.DownloadEngine
import org.json.JSONException
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.security.DigestInputStream
import java.security.MessageDigest

/**
 * Names and file rules for the user-visible models folder (`Download/Mimir/models`).
 * Kept free of Android state so the rules run as plain JVM tests.
 */
object ModelFolderFiles {
    /** The folder under the shared Download directory. */
    const val FOLDER_IN_DOWNLOADS = "Mimir/models"

    /** The same folder as a MediaStore / SAF relative path on the primary volume. */
    const val RELATIVE_PATH = "Download/$FOLDER_IN_DOWNLOADS"

    /** A download still in progress (#11); renamed only after it passes its checks. */
    const val PART_SUFFIX = DownloadEngine.PART_SUFFIX

    /** An import or migration copy still in progress; also ends in `.part` so users can tell. */
    const val COPY_PART_SUFFIX = ".copy$PART_SUFFIX"

    /** The metadata file written next to each model: `<file>.json`. */
    const val SIDECAR_SUFFIX = ".json"

    private const val COPY_BUFFER_SIZE = 1024 * 1024
    private const val MAX_SCAN_DEPTH = 6

    fun isPartial(name: String): Boolean = name.endsWith(PART_SUFFIX, ignoreCase = true)

    fun isSidecar(name: String): Boolean = name.endsWith(SIDECAR_SUFFIX, ignoreCase = true)

    /** True for a finished model file the folder lists: a `.gguf` that is not a partial. */
    fun isListedModel(name: String): Boolean = DownloadChecks.isModelFile(name) && !isPartial(name)

    fun sidecarFor(model: File): File = File(model.parentFile, model.name + SIDECAR_SUFFIX)

    fun copyPartFor(destination: File): File = File(destination.path + COPY_PART_SUFFIX)

    /** Every finished model file under [root], depth-first, sorted by path. Partials and sidecars are left out. */
    fun listModels(root: File): List<File> {
        val found = mutableListOf<File>()
        fun walk(dir: File, depth: Int) {
            if (depth > MAX_SCAN_DEPTH) return
            val children = dir.listFiles() ?: return
            for (child in children) {
                if (child.isDirectory) {
                    walk(child, depth + 1)
                } else if (child.isFile && isListedModel(child.name)) {
                    found += child
                }
            }
        }
        walk(root, 0)
        return found.sortedBy { it.path }
    }

    /** Opens [file] for reading, or null when this app may not read it (another app's file in shared storage). */
    fun canOpen(file: File): Boolean =
        try {
            FileInputStream(file).close()
            true
        } catch (_: IOException) {
            false
        } catch (_: SecurityException) {
            false
        }

    /**
     * Copies [input] into [target] (truncating it), syncs it to disk and returns the SHA-256 of the
     * bytes copied. [onBytes] receives the running byte count.
     */
    fun copyHashing(input: InputStream, target: File, onBytes: (Long) -> Unit = {}): String {
        target.parentFile?.mkdirs()
        val digest = MessageDigest.getInstance("SHA-256")
        FileOutputStream(target, false).use { out ->
            DigestInputStream(input, digest).use { source ->
                val buffer = ByteArray(COPY_BUFFER_SIZE)
                var copied = 0L
                while (true) {
                    val read = source.read(buffer)
                    if (read < 0) break
                    out.write(buffer, 0, read)
                    copied += read
                    onBytes(copied)
                }
            }
            out.flush()
            out.fd.sync()
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }
}

/** The fields of a `<file>.json` sidecar the native side checks; the full file is written by the app. */
data class ModelSidecar(val sha256: String?, val sizeBytes: Long?) {
    companion object {
        /** The sidecar in [text], or null when it is not a JSON object. Unknown fields are ignored. */
        fun parse(text: String): ModelSidecar? =
            try {
                val json = JSONObject(text)
                ModelSidecar(
                    sha256 = DownloadChecks.normalizeSha256(json.optString("sha256", "")),
                    sizeBytes = if (json.has("sizeBytes")) json.optLong("sizeBytes", -1).takeIf { it >= 0 } else null,
                )
            } catch (_: JSONException) {
                null
            }

        fun read(file: File): ModelSidecar? =
            try {
                if (file.isFile) parse(file.readText()) else null
            } catch (_: IOException) {
                null
            }

        /** A minimal sidecar for a file imported without one, so it keeps its identity. */
        fun minimal(fileName: String, sizeBytes: Long, sha256: String, nowIso: String): String =
            JSONObject()
                .put("format", "mimir-model-sidecar")
                .put("version", 1)
                .put("file", fileName)
                .put("sizeBytes", sizeBytes)
                .put("sha256", sha256)
                .put("importedAt", nowIso)
                .toString(2)
    }
}
