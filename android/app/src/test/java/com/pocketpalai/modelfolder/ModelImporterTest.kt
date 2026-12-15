package com.pocketpal.modelfolder

import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class ModelImporterTest {
    @get:Rule
    val tmp = TemporaryFolder()

    private val indexed = mutableListOf<File>()
    private var free = Long.MAX_VALUE
    private val folder by lazy { tmp.newFolder("models") }
    private val pc by lazy { tmp.newFolder("copied-from-pc") }
    private val journal by lazy { ImportJournal(File(tmp.root, "private/import-journal.json")) }

    private fun importer() =
        ModelImporter(journal, freeSpace = { free }, index = { indexed += it }, now = { "2026-12-14T10:00:00Z" })

    private fun foreign(name: String, bytes: ByteArray) = File(pc, name).also { it.writeBytes(bytes) }

    private fun foreignSidecar(model: String, text: String) = File(pc, "$model.json").also { it.writeText(text) }

    @Test
    fun importsAForeignModelWithItsSidecarAndRemovesTheOriginal() {
        val bytes = modelBytes()
        val text = sidecarJson(bytes.size.toLong(), sha(bytes))
        val original = foreign("m.gguf", bytes)
        val originalSidecar = foreignSidecar("m.gguf", text)
        val dest = File(folder, "m.gguf")

        val outcome = importer().adopt(FakeForeign(original), FakeForeign(originalSidecar), dest, removeOriginal = true)

        assertEquals(ModelImporter.Status.IMPORTED, outcome.status)
        assertEquals(sha(bytes), outcome.sha256)
        assertArrayEquals(bytes, dest.readBytes())
        assertEquals(text, ModelFolderFiles.sidecarFor(dest).readText())
        assertFalse(original.exists())
        assertFalse(originalSidecar.exists())
        assertFalse(ModelFolderFiles.copyPartFor(dest).exists())
        assertTrue(journal.entries().isEmpty())
        assertEquals(listOf(dest, ModelFolderFiles.sidecarFor(dest)), indexed)
    }

    @Test
    fun aModelWithoutSidecarGetsOneWithItsHash() {
        val bytes = modelBytes()
        val dest = File(folder, "plain.gguf")

        importer().adopt(FakeForeign(foreign("plain.gguf", bytes)), null, dest, removeOriginal = true)

        val written = JSONObject(ModelFolderFiles.sidecarFor(dest).readText())
        assertEquals(sha(bytes), written.getString("sha256"))
        assertEquals(bytes.size.toLong(), written.getLong("sizeBytes"))
        assertEquals("plain.gguf", written.getString("file"))
    }

    @Test
    fun aHashMismatchIsFlaggedAndNothingChanges() {
        val bytes = modelBytes()
        val original = foreign("bad.gguf", bytes)
        val sidecar = foreignSidecar("bad.gguf", sidecarJson(bytes.size.toLong(), "a".repeat(64)))
        val dest = File(folder, "bad.gguf")

        val outcome = importer().adopt(FakeForeign(original), FakeForeign(sidecar), dest, removeOriginal = true)

        assertEquals(ModelImporter.Status.HASH_MISMATCH, outcome.status)
        assertTrue(original.exists())
        assertTrue(sidecar.exists())
        assertFalse(dest.exists())
        assertFalse(ModelFolderFiles.copyPartFor(dest).exists())
        assertTrue(journal.entries().isEmpty())
    }

    @Test
    fun aSizeMismatchIsFlaggedBeforeCopying() {
        val bytes = modelBytes()
        val original = foreign("short.gguf", bytes)
        val sidecar = foreignSidecar("short.gguf", sidecarJson(bytes.size + 1L, null))
        val dest = File(folder, "short.gguf")

        val outcome = importer().adopt(FakeForeign(original), FakeForeign(sidecar), dest, removeOriginal = true)

        assertEquals(ModelImporter.Status.SIZE_MISMATCH, outcome.status)
        assertFalse(ModelFolderFiles.copyPartFor(dest).exists())
        assertTrue(original.exists())
    }

    @Test
    fun aFileWithoutTheGgufMagicIsNeverImported() {
        val original = foreign("fake.gguf", ByteArray(5000) { 1 })
        val dest = File(folder, "fake.gguf")

        val outcome = importer().adopt(FakeForeign(original), null, dest, removeOriginal = true)

        assertEquals(ModelImporter.Status.NOT_MODEL, outcome.status)
        assertTrue(original.exists())
        assertFalse(dest.exists())
    }

    @Test
    fun notEnoughSpaceLeavesTheOriginal() {
        val original = foreign("big.gguf", modelBytes())
        free = 0

        val outcome = importer().adopt(FakeForeign(original), null, File(folder, "big.gguf"), removeOriginal = true)

        assertEquals(ModelImporter.Status.NO_SPACE, outcome.status)
        assertTrue(original.exists())
    }

    @Test
    fun aFolderOutsideTheModelsFolderIsCopiedNotMoved() {
        val bytes = modelBytes()
        val original = foreign("keep.gguf", bytes)
        val dest = File(folder, "local/keep.gguf")

        val outcome = importer().adopt(FakeForeign(original), null, dest, removeOriginal = false)

        assertEquals(ModelImporter.Status.IMPORTED, outcome.status)
        assertTrue(original.exists())
        assertArrayEquals(bytes, dest.readBytes())
    }

    @Test
    fun anOriginalThatCannotBeRemovedAbortsWithoutADuplicate() {
        val bytes = modelBytes()
        val original = foreign("locked.gguf", bytes)
        val dest = File(folder, "locked.gguf")

        val outcome = importer().adopt(FakeForeign(original, deletable = false), null, dest, removeOriginal = true)

        assertEquals(ModelImporter.Status.FAILED, outcome.status)
        assertTrue(original.exists())
        assertFalse(dest.exists())
        assertFalse(ModelFolderFiles.copyPartFor(dest).exists())
        assertTrue(journal.entries().isEmpty())
    }

    @Test
    fun anExistingDestinationIsLeftAlone() {
        val dest = File(folder, "own.gguf").also { it.writeBytes(modelBytes(seed = 2)) }

        val outcome = importer().adopt(FakeForeign(foreign("own.gguf", modelBytes())), null, dest, removeOriginal = true)

        assertEquals(ModelImporter.Status.EXISTS, outcome.status)
        assertArrayEquals(modelBytes(seed = 2), dest.readBytes())
    }

    @Test
    fun recoverFinishesAnImportKilledAfterTheOriginalWasRemoved() {
        val bytes = modelBytes()
        val dest = File(folder, "m.gguf")
        val text = sidecarJson(bytes.size.toLong(), sha(bytes))
        ModelFolderFiles.copyPartFor(dest).writeBytes(bytes)
        journal.put(ImportJournal.Entry(dest.path, bytes.size.toLong(), sha(bytes), text))

        val done = importer().recover()

        assertEquals(listOf(dest), done)
        assertArrayEquals(bytes, dest.readBytes())
        assertEquals(text, ModelFolderFiles.sidecarFor(dest).readText())
        assertFalse(ModelFolderFiles.copyPartFor(dest).exists())
        assertTrue(journal.entries().isEmpty())
    }

    @Test
    fun recoverDropsACopyThatNoLongerMatches() {
        val bytes = modelBytes()
        val dest = File(folder, "m.gguf")
        ModelFolderFiles.copyPartFor(dest).writeBytes(bytes.copyOf(100))
        journal.put(ImportJournal.Entry(dest.path, bytes.size.toLong(), sha(bytes), "{}"))

        val done = importer().recover()

        assertTrue(done.isEmpty())
        assertFalse(dest.exists())
        assertFalse(ModelFolderFiles.copyPartFor(dest).exists())
        assertTrue(journal.entries().isEmpty())
    }

    @Test
    fun theJournalSurvivesAReload() {
        val file = File(tmp.root, "j/journal.json")
        ImportJournal(file).put(ImportJournal.Entry("/x/a.gguf", 10, "b".repeat(64), "{\"a\":1}"))

        val entries = ImportJournal(file).entries()

        assertEquals(listOf(ImportJournal.Entry("/x/a.gguf", 10, "b".repeat(64), "{\"a\":1}")), entries)
    }
}
