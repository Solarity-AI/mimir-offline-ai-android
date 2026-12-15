package com.pocketpal.modelfolder

import android.util.Log
import com.pocketpal.download.DownloadChecks
import java.io.File
import java.io.IOException

/**
 * Moves one model from private storage into the visible folder without ever losing it:
 * copy to `<dest>.copy.part`, sync, re-read and compare the SHA-256 with the source,
 * rename into place, index, and only then delete the source.
 *
 * Every step can run again, so a run cut short by a kill resumes on the next call:
 * - killed while copying: the stale copy is thrown away and the copy restarts;
 * - killed after the rename: the destination is hashed against the source and the source is removed.
 * The source stays loadable until the destination is verified.
 */
class ModelMigrator(
    private val freeSpace: (File) -> Long = DownloadChecks::usableSpace,
    private val index: (List<File>) -> Unit = {},
    private val hash: (File) -> String? = { DownloadChecks.sha256(it) },
) {
    enum class Status(val code: String) {
        MOVED("moved"),
        MISSING("missing"),
        NO_SPACE("no-space"),
        CONFLICT("conflict"),
        FAILED("failed"),
    }

    data class Outcome(val status: Status, val error: String? = null)

    fun migrate(source: File, destination: File, onBytes: (copied: Long, total: Long) -> Unit = { _, _ -> }): Outcome {
        if (!source.isFile) {
            return if (destination.isFile) Outcome(Status.MOVED) else Outcome(Status.MISSING)
        }
        if (source.canonicalPath == destination.canonicalPath) return Outcome(Status.MOVED)
        if (destination.exists()) return finishInterrupted(source, destination)

        val total = source.length()
        val part = ModelFolderFiles.copyPartFor(destination)
        part.delete()
        destination.parentFile?.mkdirs()
        DownloadChecks.noSpaceError(total, freeSpace(destination))?.let { return Outcome(Status.NO_SPACE, it) }

        return try {
            val sourceHash = source.inputStream().use { input ->
                ModelFolderFiles.copyHashing(input, part) { onBytes(it, total) }
            }
            val copyHash = if (part.length() == total) hash(part) else null
            if (copyHash != sourceHash) {
                part.delete()
                return Outcome(Status.FAILED, "The copy does not match the original")
            }
            if (!part.renameTo(destination)) {
                part.delete()
                return Outcome(Status.FAILED, "Could not move the copy into place")
            }
            index(listOf(destination))
            deleteSource(source)
            Outcome(Status.MOVED)
        } catch (e: IOException) {
            Log.w(TAG, "Copy failed for ${source.name}: $e")
            part.delete()
            Outcome(Status.FAILED, e.message ?: e.javaClass.simpleName)
        }
    }

    /** The destination already exists: finish a run cut short after the rename, or keep both on a conflict. */
    private fun finishInterrupted(source: File, destination: File): Outcome {
        if (source.length() != destination.length()) return Outcome(Status.CONFLICT, CONFLICT_ERROR)
        val sourceHash = hash(source) ?: return Outcome(Status.FAILED, "Could not read the original")
        if (hash(destination) != sourceHash) return Outcome(Status.CONFLICT, CONFLICT_ERROR)
        index(listOf(destination))
        deleteSource(source)
        return Outcome(Status.MOVED)
    }

    private fun deleteSource(source: File) {
        // A source that survives is harmless: the next run finds the verified copy and retries this.
        if (!source.delete()) Log.w(TAG, "Could not remove the private copy of ${source.name}")
    }

    companion object {
        private const val TAG = "ModelMigrator"
        const val CONFLICT_ERROR = "A different file with this name is already in the models folder"
    }
}
