package com.pocketpal.rag

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import kotlin.math.sqrt
import kotlin.random.Random

class VectorIndexStoreTest {
    @get:Rule
    val tmp = TemporaryFolder()

    private val folder by lazy { File(tmp.root, "files/rag") }

    // File.renameTo replaces a file on Android and Linux, but not on Windows.
    private val store by lazy {
        if (File.separatorChar == '/') {
            VectorIndexStore(folder)
        } else {
            VectorIndexStore(folder) { part, target ->
                Files.move(part.toPath(), target.toPath(), StandardCopyOption.REPLACE_EXISTING)
                true
            }
        }
    }

    private fun save(docId: String, dim: Int, vararg values: Float) =
        store.write(docId, dim, values.size) { values[it] }

    private fun rows(docIds: List<String>, query: FloatArray, topK: Int) =
        store.search(docIds, query, topK).map { it.docId to it.index }

    private fun codeOf(action: () -> Unit): String =
        assertThrows(VectorIndexException::class.java) { action() }.code

    @Test
    fun findsTheBestMatchesOfOneDocumentInOrder() {
        save("a", 2, 1f, 0f, 0f, 1f, 1f, 1f, -1f, 0f, 3f, 1f)

        val matches = store.search(listOf("a"), floatArrayOf(2f, 0f), 5)

        assertEquals(listOf(0, 4, 2, 1, 3), matches.map { it.index })
        val expected = doubleArrayOf(1.0, 3 / sqrt(10.0), 1 / sqrt(2.0), 0.0, -1.0)
        assertArrayEquals(expected, matches.map { it.score }.toDoubleArray(), 1e-9)
        assertEquals(listOf("a" to 0, "a" to 4), rows(listOf("a"), floatArrayOf(2f, 0f), 2))
    }

    @Test
    fun mergesTheMatchesOfOnlyTheAskedDocuments() {
        save("a", 2, 1f, 0f, 0f, 1f)
        save("b", 2, 1f, 1f, 5f, 0.1f)
        save("c", 2, 1f, 0f)

        assertEquals(listOf("a" to 0, "b" to 1, "b" to 0), rows(listOf("b", "a"), floatArrayOf(1f, 0f), 3))
        assertEquals(emptyList<Any>(), rows(emptyList(), floatArrayOf(1f, 0f), 3))
    }

    @Test
    fun agreesWithAFullSortOfManyVectors() {
        val random = Random(31)
        val dim = 48
        val vectors = listOf("a", "b", "c").associateWith { FloatArray(dim * 700) { random.nextFloat() - 0.5f } }
        vectors.forEach { (docId, values) -> save(docId, dim, *values) }
        val query = FloatArray(dim) { random.nextFloat() - 0.5f }
        fun length(values: List<Float>) = sqrt(values.sumOf { it.toDouble() * it })
        val sorted = vectors.flatMap { (docId, values) ->
            values.toList().chunked(dim).mapIndexed { index, row ->
                val dot = row.indices.sumOf { row[it].toDouble() * query[it] }
                Triple(docId, index, dot / (length(row) * length(query.toList())))
            }
        }.sortedByDescending { it.third }

        for (topK in listOf(1, 10, 2_099, 2_100)) {
            val matches = store.search(listOf("a", "b", "c"), query, topK)
            assertEquals(sorted.take(topK).map { it.first to it.second }, matches.map { it.docId to it.index })
        }
    }

    @Test
    fun equalScoresHaveAFixedOrder() {
        save("b", 2, 1f, 0f, 1f, 0f)
        save("a", 2, 1f, 0f, 1f, 0f)
        val expected = listOf("a" to 0, "a" to 1, "b" to 0)

        assertEquals(expected, rows(listOf("a", "b"), floatArrayOf(1f, 0f), 3))
        assertEquals(expected, rows(listOf("b", "a"), floatArrayOf(1f, 0f), 3))
        // A document that is asked for twice still counts once.
        assertEquals(listOf("a" to 0, "a" to 1), rows(listOf("a", "a"), floatArrayOf(1f, 0f), 3))
    }

    @Test
    fun aVectorWithoutADirectionKeepsItsRowAndNeverMatches() {
        val nan = Float.NaN
        val infinite = Float.POSITIVE_INFINITY
        save("a", 2, 0f, 0f, nan, 1f, infinite, 1f, -1f, -infinite, 1f, 0f)

        assertEquals(listOf("a" to 4), rows(listOf("a"), floatArrayOf(1f, 0f), 10))
        for (query in listOf(floatArrayOf(0f, 0f), floatArrayOf(nan, 1f), floatArrayOf(infinite, 1f))) {
            assertEquals(emptyList<Any>(), rows(listOf("a"), query, 10))
        }
    }

    @Test
    fun veryLargeAndVerySmallValuesStillGiveTheirDirection() {
        save("a", 2, Float.MAX_VALUE, 0f, Float.MIN_VALUE, Float.MIN_VALUE)

        val matches = store.search(listOf("a"), floatArrayOf(Float.MAX_VALUE, 0f), 2)

        assertEquals(listOf(0, 1), matches.map { it.index })
        assertArrayEquals(doubleArrayOf(1.0, 1 / sqrt(2.0)), matches.map { it.score }.toDoubleArray(), 1e-9)
    }

    @Test
    fun aWrongDimensionIsAnError() {
        assertEquals("E_VECTOR_INPUT", codeOf { save("a", 3, 1f, 2f, 3f, 4f) })
        for (dim in listOf(0, -1, VectorIndexStore.MAX_DIM + 1)) {
            assertEquals("E_VECTOR_INPUT", codeOf { save("a", dim) })
        }
        assertFalse(folder.exists())

        save("a", 2, 1f, 0f)
        assertEquals("E_VECTOR_DIMENSION", codeOf { store.search(listOf("a"), floatArrayOf(1f, 0f, 0f), 1) })
        assertEquals("E_VECTOR_INPUT", codeOf { store.search(listOf("a"), floatArrayOf(), 1) })
    }

    @Test
    fun writesAHeaderAndThenLittleEndianFloats() {
        save("a", 2, 1f, -2.5f, 0f, 3f)

        val expected = ByteBuffer.allocate(28).order(ByteOrder.LITTLE_ENDIAN)
            .put("RVF1".toByteArray()).putInt(2).putInt(2)
            .putFloat(1f).putFloat(-2.5f).putFloat(0f).putFloat(3f)
        assertArrayEquals(expected.array(), File(folder, "a.f32").readBytes())
    }

    @Test
    fun aDamagedFileIsAnErrorAndGivesNoNumbers() {
        save("good", 2, 1f, 0f)
        save("a", 2, 1f, 0f, 0f, 1f)
        val file = File(folder, "a.f32")
        val bytes = file.readBytes()
        fun with(position: Int, value: Int) =
            bytes.copyOf().also { ByteBuffer.wrap(it).order(ByteOrder.LITTLE_ENDIAN).putInt(position, value) }

        val damaged = mapOf(
            "empty" to ByteArray(0),
            "cut in the header" to bytes.copyOf(11),
            "only the header" to bytes.copyOf(12),
            "cut in the last vector" to bytes.copyOf(bytes.size - 1),
            "without the last vector" to bytes.copyOf(bytes.size - 8),
            "longer than the header says" to bytes.copyOf(bytes.size + 8),
            "another kind of file" to with(0, 0x46554747),
            "length 0" to with(4, 0),
            "length below 0" to with(4, -2),
            "length too large" to with(4, Int.MAX_VALUE),
            "count below 0" to with(8, -2),
            "count too large" to with(8, Int.MAX_VALUE),
        )
        for ((name, content) in damaged) {
            file.writeBytes(content)
            assertEquals(name, "E_VECTOR_CORRUPT", codeOf { store.search(listOf("good", "a"), floatArrayOf(1f, 0f), 3) })
        }

        save("a", 2, 0f, 1f)
        assertEquals(listOf("good" to 0, "a" to 0), rows(listOf("good", "a"), floatArrayOf(1f, 0f), 3))
    }

    @Test
    fun aDocumentWithoutAnIndexIsAnError() {
        save("a", 2, 1f, 0f)

        assertEquals("E_VECTOR_MISSING", codeOf { store.search(listOf("a", "b"), floatArrayOf(1f, 0f), 3) })
    }

    @Test
    fun aDocumentWithoutTextHasAnEmptyIndex() {
        save("a", 2)

        assertEquals(emptyList<Any>(), rows(listOf("a"), floatArrayOf(1f, 0f), 3))
    }

    @Test
    fun anUnsafeDocumentIdNeverReachesAFile() {
        val outside = File(tmp.root, "files/outside.f32").apply { parentFile?.mkdirs() }.apply { writeText("keep") }

        for (docId in listOf("", ".", "..", "../outside", "a/b", "a\\b", "a.b", "a b", "a\n", "a\u0000", "é", "a".repeat(129))) {
            assertEquals("E_VECTOR_DOC_ID", codeOf { save(docId, 1, 1f) })
            assertEquals("E_VECTOR_DOC_ID", codeOf { store.search(listOf(docId), floatArrayOf(1f), 0) })
            assertEquals("E_VECTOR_DOC_ID", codeOf { store.delete(docId) })
        }

        assertEquals("keep", outside.readText())
        assertFalse(folder.exists())
        save("aZ09_-", 1, 1f)
        assertTrue(File(folder, "aZ09_-.f32").isFile)
    }

    @Test
    fun topKCanBeZeroOrAboveTheNumberOfVectors() {
        save("a", 2, 1f, 0f, 0f, 1f)

        assertEquals(emptyList<Any>(), rows(listOf("a"), floatArrayOf(1f, 0f), 0))
        assertEquals(listOf("a" to 0, "a" to 1), rows(listOf("a"), floatArrayOf(1f, 0f), Int.MAX_VALUE))
        assertEquals("E_VECTOR_INPUT", codeOf { store.search(listOf("a"), floatArrayOf(1f, 0f), -1) })
    }

    @Test
    fun deleteRemovesTheIndexAndTheRestOfAStoppedWrite() {
        save("a", 1, 1f)
        save("b", 1, 1f)
        File(folder, "a.f32.part").writeText("stopped")

        assertTrue(store.delete("a"))
        assertFalse(store.delete("a"))

        assertEquals(listOf("b.f32"), folder.list()?.toList())
        assertEquals("E_VECTOR_MISSING", codeOf { store.search(listOf("a"), floatArrayOf(1f), 1) })
    }

    @Test
    fun aNewIndexReplacesTheOldOne() {
        save("a", 2, 1f, 0f, 1f, 0f, 1f, 0f)
        save("a", 3, 0f, 0f, 1f)

        assertEquals(listOf("a" to 0), rows(listOf("a"), floatArrayOf(0f, 0f, 1f), 10))
        assertEquals(listOf("a.f32"), folder.list()?.toList())
    }

    @Test
    fun aWriteThatStopsHalfwayKeepsTheOldIndex() {
        save("a", 2, 1f, 0f)
        val old = File(folder, "a.f32").readBytes()

        assertThrows(IllegalStateException::class.java) {
            store.write("a", 2, 100_000) { if (it < 90_000) 1f else throw IllegalStateException("stopped") }
        }
        val blocked = VectorIndexStore(folder) { _, _ -> false }
        assertEquals("E_VECTOR_IO", codeOf { blocked.write("a", 2, 2) { 1f } })

        assertArrayEquals(old, File(folder, "a.f32").readBytes())
        assertEquals(listOf("a.f32"), folder.list()?.toList())
    }
}
