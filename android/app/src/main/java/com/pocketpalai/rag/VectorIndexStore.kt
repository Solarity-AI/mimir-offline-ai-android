package com.pocketpal.rag

import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.DataInputStream
import java.io.EOFException
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Collections
import java.util.PriorityQueue
import kotlin.math.sqrt

/** A failure the caller can act on. The codes are explained in `src/specs/NativeVectorIndex.ts`. */
class VectorIndexException(val code: String, message: String, cause: Throwable? = null) : Exception(message, cause) {
    companion object {
        const val DOC_ID = "E_VECTOR_DOC_ID"
        const val INPUT = "E_VECTOR_INPUT"
        const val DIMENSION = "E_VECTOR_DIMENSION"
        const val MISSING = "E_VECTOR_MISSING"
        const val CORRUPT = "E_VECTOR_CORRUPT"
        const val IO = "E_VECTOR_IO"
    }
}

/**
 * The vectors of each document in one file, `<docId>.f32`, and a cosine search over them.
 *
 * A file has a header of 12 bytes ("RVF1", vector length, number of vectors) and then the vectors
 * as float32, all little-endian. The row of a vector is the `chunk_index` of its text chunk. So a
 * vector without a direction (only zeros, or a value that is not finite) keeps its row, and the
 * search skips it.
 *
 * No Android classes here, so plain JVM tests cover this file.
 */
class VectorIndexStore(
    private val folder: File,
    private val replace: (part: File, target: File) -> Boolean = File::renameTo,
) {
    /** The values to save, read one by one so that no second copy of them is needed. */
    fun interface Values {
        fun at(position: Int): Float
    }

    data class Match(val docId: String, val index: Int, val score: Double)

    /** Saves [size] values as vectors of length [dim]. The old index stays until the new file is complete. */
    fun write(docId: String, dim: Int, size: Int, values: Values) {
        val target = fileFor(docId)
        if (dim !in 1..MAX_DIM) {
            throw VectorIndexException(VectorIndexException.INPUT, "A vector has 1 to $MAX_DIM values, not $dim")
        }
        if (size % dim != 0) {
            throw VectorIndexException(VectorIndexException.INPUT, "$size values are not whole vectors of $dim values")
        }
        val count = size / dim
        val part = partFor(target)
        try {
            if (!folder.isDirectory && !folder.mkdirs() && !folder.isDirectory) throw IOException("No folder for the index")
            FileOutputStream(part).use { file ->
                val output = BufferedOutputStream(file, BUFFER_BYTES)
                val header = ByteArray(HEADER_BYTES)
                littleEndian(header).putInt(0, MAGIC).putInt(DIM_AT, dim).putInt(COUNT_AT, count)
                output.write(header)
                val row = ByteArray(dim * Float.SIZE_BYTES)
                val numbers = littleEndian(row)
                for (index in 0 until count) {
                    for (column in 0 until dim) {
                        numbers.putFloat(column * Float.SIZE_BYTES, values.at(index * dim + column))
                    }
                    output.write(row)
                }
                output.flush()
                file.fd.sync()
            }
            if (!replace(part, target)) throw IOException("The new file could not take the place of the old one")
        } catch (e: IOException) {
            throw VectorIndexException(VectorIndexException.IO, "Could not save the index of $docId: ${e.message}", e)
        } finally {
            part.delete()
        }
    }

    /**
     * The [topK] best matches over all these documents: highest cosine similarity first, equal ones
     * by document id and row. Reads each file once and keeps one row and [topK] matches in memory.
     */
    fun search(docIds: Collection<String>, query: FloatArray, topK: Int): List<Match> {
        val files = docIds.distinct().map { it to fileFor(it) }
        if (topK < 0) throw VectorIndexException(VectorIndexException.INPUT, "topK is $topK")
        if (query.isEmpty()) throw VectorIndexException(VectorIndexException.INPUT, "The query has no values")
        val querySquares = query.sumOf { it.toDouble() * it }
        if (topK == 0 || !hasDirection(querySquares)) return emptyList()

        // The worst match is at the head, ready to be replaced. Not sized by topK, which can be huge.
        val best = PriorityQueue(INITIAL_MATCHES, Collections.reverseOrder(BEST_FIRST))
        for ((docId, file) in files) {
            scan(docId, file, query) { index, dot, squares ->
                val score = dot / (sqrt(squares) * sqrt(querySquares))
                offer(best, topK, docId, index, score)
            }
        }
        return best.sortedWith(BEST_FIRST)
    }

    /** Removes the index of a document; false when it had none. */
    fun delete(docId: String): Boolean {
        val file = fileFor(docId)
        partFor(file).delete()
        if (!file.exists()) return false
        if (!file.delete() && file.exists()) {
            throw VectorIndexException(VectorIndexException.IO, "Could not delete the index of $docId")
        }
        return true
    }

    private fun interface Row {
        fun visit(index: Int, dot: Double, squares: Double)
    }

    /** Calls [visit] for each row with a direction, with its dot product with [query] and its sum of squares. */
    private fun scan(docId: String, file: File, query: FloatArray, visit: Row) {
        if (!file.isFile) throw VectorIndexException(VectorIndexException.MISSING, "Document $docId has no index")
        try {
            DataInputStream(BufferedInputStream(FileInputStream(file), BUFFER_BYTES)).use { input ->
                val header = ByteArray(HEADER_BYTES)
                input.readFully(header)
                val fields = littleEndian(header)
                val dim = fields.getInt(DIM_AT)
                val count = fields.getInt(COUNT_AT)
                val sound = fields.getInt(0) == MAGIC && dim in 1..MAX_DIM && count >= 0 &&
                    file.length() == HEADER_BYTES + count.toLong() * dim * Float.SIZE_BYTES
                if (!sound) throw corrupt(docId)
                if (dim != query.size) {
                    throw VectorIndexException(
                        VectorIndexException.DIMENSION,
                        "The query has ${query.size} values, the vectors of $docId have $dim",
                    )
                }
                val row = ByteArray(dim * Float.SIZE_BYTES)
                val numbers = littleEndian(row)
                for (index in 0 until count) {
                    input.readFully(row)
                    var dot = 0.0
                    var squares = 0.0
                    for (column in 0 until dim) {
                        val value = numbers.getFloat(column * Float.SIZE_BYTES).toDouble()
                        dot += value * query[column]
                        squares += value * value
                    }
                    if (hasDirection(squares)) visit.visit(index, dot, squares)
                }
            }
        } catch (e: EOFException) {
            throw corrupt(docId, e)
        } catch (e: IOException) {
            throw VectorIndexException(VectorIndexException.IO, "Could not read the index of $docId: ${e.message}", e)
        }
    }

    private fun offer(best: PriorityQueue<Match>, topK: Int, docId: String, index: Int, score: Double) {
        val worst = if (best.size < topK) null else best.peek()
        // Most rows end here, before anything is allocated for them.
        if (worst != null && score < worst.score) return
        val match = Match(docId, index, score)
        if (worst != null) {
            if (BEST_FIRST.compare(match, worst) > 0) return
            best.poll()
        }
        best.add(match)
    }

    private fun fileFor(docId: String): File {
        // Without dots and separators an id can't name a file outside the folder.
        if (!SAFE_DOC_ID.matches(docId)) {
            throw VectorIndexException(VectorIndexException.DOC_ID, "This document id can't name an index file")
        }
        return File(folder, "$docId.f32")
    }

    private fun partFor(target: File) = File(folder, "${target.name}.part")

    private fun corrupt(docId: String, cause: Throwable? = null) =
        VectorIndexException(VectorIndexException.CORRUPT, "The index of $docId is damaged", cause)

    companion object {
        const val MAX_DIM = 8_192
        private const val MAGIC = 0x31465652 // "RVF1" in little-endian bytes
        private const val DIM_AT = 4
        private const val COUNT_AT = 8
        private const val HEADER_BYTES = 12
        private const val BUFFER_BYTES = 64 * 1024
        private const val INITIAL_MATCHES = 16
        private val SAFE_DOC_ID = Regex("[A-Za-z0-9_-]{1,128}")
        private val BEST_FIRST: Comparator<Match> =
            compareByDescending<Match> { it.score }.thenBy { it.docId }.thenBy { it.index }

        // Only absolute reads and writes on it: flip() and clear() compiled against a new SDK
        // are missing on Android 7 and 8.
        private fun littleEndian(bytes: ByteArray): ByteBuffer = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)

        /** False for a vector of only zeros and for one with a value that is NaN or infinite. */
        private fun hasDirection(squares: Double) = squares > 0.0 && squares < Double.POSITIVE_INFINITY
    }
}
