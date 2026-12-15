package com.pocketpal.modelfolder

import android.util.Log
import com.pocketpal.download.DownloadChecks
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.io.InputStream

/** A file the app can read only through a folder grant (copied in from a PC, or left by an earlier install). */
interface ForeignFile {
    val name: String
    val length: Long
    fun open(): InputStream
    fun delete(): Boolean
}

/**
 * Imports that passed their checks but were not yet renamed into place, kept in private storage
 * so a kill between removing the original and the rename never loses the model.
 */
class ImportJournal(private val file: File) {
    data class Entry(val destination: String, val sizeBytes: Long, val sha256: String, val sidecar: String)

    @Synchronized
    fun entries(): List<Entry> {
        val text = try {
            if (file.isFile) file.readText() else return emptyList()
        } catch (_: IOException) {
            return emptyList()
        }
        return try {
            val array = JSONArray(text)
            (0 until array.length()).map { i ->
                val json = array.getJSONObject(i)
                Entry(
                    json.getString("destination"),
                    json.getLong("sizeBytes"),
                    json.getString("sha256"),
                    json.getString("sidecar"),
                )
            }
        } catch (e: JSONException) {
            Log.w(TAG, "Ignoring an unreadable import journal: $e")
            emptyList()
        }
    }

    @Synchronized
    fun put(entry: Entry) = write(entries().filter { it.destination != entry.destination } + entry)

    @Synchronized
    fun remove(destination: String) = write(entries().filter { it.destination != destination })

    private fun write(entries: List<Entry>) {
        val array = JSONArray()
        entries.forEach {
            array.put(
                JSONObject()
                    .put("destination", it.destination)
                    .put("sizeBytes", it.sizeBytes)
                    .put("sha256", it.sha256)
                    .put("sidecar", it.sidecar),
            )
        }
        file.parentFile?.mkdirs()
        val tmp = File(file.path + ".tmp")
        tmp.writeText(array.toString())
        if (!tmp.renameTo(file)) {
            file.delete()
            tmp.renameTo(file)
        }
    }

    private companion object {
        const val TAG = "ImportJournal"
    }
}

/**
 * Makes a foreign model file an app-owned file at [destination] so it loads by direct path with mmap:
 * check the GGUF magic and the sidecar's size, copy to `<dest>.copy.part`, check the SHA-256 against
 * the sidecar, journal it, remove the original (when it sat in the models folder), then rename and index.
 */
class ModelImporter(
    private val journal: ImportJournal,
    private val freeSpace: (File) -> Long = DownloadChecks::usableSpace,
    private val index: (List<File>) -> Unit = {},
    private val hash: (File) -> String? = { DownloadChecks.sha256(it) },
    private val now: () -> String = { isoNow() },
) {
    enum class Status(val code: String) {
        IMPORTED("imported"),
        EXISTS("exists"),
        NOT_MODEL("not-model"),
        SIZE_MISMATCH("size-mismatch"),
        HASH_MISMATCH("hash-mismatch"),
        NO_SPACE("no-space"),
        FAILED("failed"),
    }

    data class Outcome(val status: Status, val sha256: String? = null, val error: String? = null)

    fun adopt(
        source: ForeignFile,
        sidecar: ForeignFile?,
        destination: File,
        removeOriginal: Boolean,
        onBytes: (copied: Long, total: Long) -> Unit = { _, _ -> },
    ): Outcome {
        if (destination.exists()) return Outcome(Status.EXISTS)
        val part = ModelFolderFiles.copyPartFor(destination)
        return try {
            val head = ByteArray(MAGIC_SIZE)
            val headRead = source.open().use { readFully(it, head) }
            if (headRead < MAGIC_SIZE || !DownloadChecks.hasModelMagic(head)) return Outcome(Status.NOT_MODEL)

            val sidecarText = sidecar?.let { s -> s.open().use { it.readBytes().toString(Charsets.UTF_8) } }
            val parsed = sidecarText?.let(ModelSidecar::parse)
            if (parsed?.sizeBytes != null && parsed.sizeBytes != source.length) return Outcome(Status.SIZE_MISMATCH)

            destination.parentFile?.mkdirs()
            DownloadChecks.noSpaceError(source.length, freeSpace(destination))?.let {
                return Outcome(Status.NO_SPACE, error = it)
            }
            val sha = source.open().use { input ->
                ModelFolderFiles.copyHashing(input, part) { onBytes(it, source.length) }
            }
            if (part.length() != source.length) {
                part.delete()
                return Outcome(Status.FAILED, error = "The copy is incomplete")
            }
            if (parsed?.sha256 != null && parsed.sha256 != sha) {
                part.delete()
                return Outcome(Status.HASH_MISMATCH, sha)
            }
            val sidecarOut = if (parsed != null) sidecarText else ModelSidecar.minimal(destination.name, source.length, sha, now())
            val entry = ImportJournal.Entry(destination.path, source.length, sha, sidecarOut)
            journal.put(entry)
            if (removeOriginal) {
                if (!source.delete()) {
                    journal.remove(destination.path)
                    part.delete()
                    return Outcome(Status.FAILED, error = "Could not replace the copied file")
                }
                sidecar?.delete()
            }
            if (!finish(entry, part)) return Outcome(Status.FAILED, sha, "Could not move the copy into place")
            Outcome(Status.IMPORTED, sha)
        } catch (e: IOException) {
            Log.w(TAG, "Import failed for ${source.name}: $e")
            if (journal.entries().none { it.destination == destination.path }) part.delete()
            Outcome(Status.FAILED, error = e.message ?: e.javaClass.simpleName)
        }
    }

    /**
     * Finishes every journaled import a kill cut short: a verified copy is renamed into place;
     * a copy that no longer matches is dropped. Returns the files now in place.
     */
    fun recover(): List<File> {
        val done = mutableListOf<File>()
        for (entry in journal.entries()) {
            val destination = File(entry.destination)
            val part = ModelFolderFiles.copyPartFor(destination)
            when {
                destination.exists() -> {
                    writeSidecar(destination, entry.sidecar)
                    journal.remove(entry.destination)
                    part.delete()
                    done += destination
                }
                part.length() == entry.sizeBytes && hash(part) == entry.sha256 -> {
                    if (finish(entry, part)) done += destination
                }
                else -> {
                    Log.w(TAG, "Dropping an import that no longer matches: ${destination.name}")
                    part.delete()
                    journal.remove(entry.destination)
                }
            }
        }
        return done
    }

    private fun finish(entry: ImportJournal.Entry, part: File): Boolean {
        val destination = File(entry.destination)
        if (!part.renameTo(destination)) return false
        writeSidecar(destination, entry.sidecar)
        index(listOf(destination, ModelFolderFiles.sidecarFor(destination)))
        journal.remove(entry.destination)
        return true
    }

    private fun writeSidecar(destination: File, text: String) {
        val sidecar = ModelFolderFiles.sidecarFor(destination)
        try {
            if (!sidecar.exists()) sidecar.writeText(text)
        } catch (e: IOException) {
            Log.w(TAG, "Could not write the sidecar for ${destination.name}: $e")
        }
    }

    private fun readFully(input: InputStream, into: ByteArray): Int {
        var total = 0
        while (total < into.size) {
            val read = input.read(into, total, into.size - total)
            if (read < 0) break
            total += read
        }
        return total
    }

    private companion object {
        const val TAG = "ModelImporter"
        const val MAGIC_SIZE = 4

        // java.time needs API 26; minSdk is 24.
        fun isoNow(): String =
            java.text.SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", java.util.Locale.ROOT)
                .apply { timeZone = java.util.TimeZone.getTimeZone("UTC") }
                .format(java.util.Date())
    }
}
