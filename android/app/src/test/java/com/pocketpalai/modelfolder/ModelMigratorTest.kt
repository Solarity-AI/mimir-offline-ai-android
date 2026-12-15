package com.pocketpal.modelfolder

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
import java.io.IOException

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class ModelMigratorTest {
    @get:Rule
    val tmp = TemporaryFolder()

    private val indexed = mutableListOf<File>()
    private var free = Long.MAX_VALUE

    private val privateDir by lazy { tmp.newFolder("private", "models", "hf", "author", "repo") }
    private val folder by lazy { tmp.newFolder("Download", "Mimir", "models") }

    private fun migrator(hash: ((File) -> String?)? = null) =
        if (hash == null) {
            ModelMigrator(freeSpace = { free }, index = { indexed += it })
        } else {
            ModelMigrator(freeSpace = { free }, index = { indexed += it }, hash = hash)
        }

    private fun source(name: String = "model.gguf", bytes: ByteArray = modelBytes()) =
        File(privateDir, name).also { it.writeBytes(bytes) }

    private fun dest(name: String = "model.gguf") = File(folder, "hf/author/repo/$name")

    @Test
    fun movesAVerifiedCopyAndDeletesTheSourceLast() {
        val bytes = modelBytes()
        val source = source(bytes = bytes)
        val dest = dest()
        val progress = mutableListOf<Long>()

        val outcome = migrator().migrate(source, dest) { copied, _ -> progress += copied }

        assertEquals(ModelMigrator.Status.MOVED, outcome.status)
        assertArrayEquals(bytes, dest.readBytes())
        assertFalse(source.exists())
        assertFalse(ModelFolderFiles.copyPartFor(dest).exists())
        assertEquals(listOf(dest), indexed)
        assertEquals(bytes.size.toLong(), progress.last())
    }

    @Test
    fun killDuringTheCopyKeepsTheSourceAndTheNextRunFinishes() {
        val bytes = modelBytes()
        val source = source(bytes = bytes)
        val dest = dest()

        val killed = migrator().migrate(source, dest) { copied, _ -> if (copied > 0) throw IOException("killed") }

        assertEquals(ModelMigrator.Status.FAILED, killed.status)
        assertArrayEquals(bytes, source.readBytes())
        assertFalse(dest.exists())

        // A real kill leaves the half copy behind; the next start throws it away and copies again.
        ModelFolderFiles.copyPartFor(dest).writeBytes(bytes.copyOf(1000))
        val resumed = migrator().migrate(source, dest)

        assertEquals(ModelMigrator.Status.MOVED, resumed.status)
        assertArrayEquals(bytes, dest.readBytes())
        assertFalse(source.exists())
        assertFalse(ModelFolderFiles.copyPartFor(dest).exists())
    }

    @Test
    fun killAfterTheRenameOnlyDeletesTheSourceOnResume() {
        val bytes = modelBytes()
        val source = source(bytes = bytes)
        val dest = dest().also { it.parentFile!!.mkdirs(); it.writeBytes(bytes) }

        val outcome = migrator().migrate(source, dest)

        assertEquals(ModelMigrator.Status.MOVED, outcome.status)
        assertFalse(source.exists())
        assertArrayEquals(bytes, dest.readBytes())
    }

    @Test
    fun aDifferentFileAtTheDestinationKeepsBoth() {
        val mine = modelBytes(seed = 1)
        val theirs = modelBytes(seed = 3)
        val source = source(bytes = mine)
        val dest = dest().also { it.parentFile!!.mkdirs(); it.writeBytes(theirs) }

        val outcome = migrator().migrate(source, dest)

        assertEquals(ModelMigrator.Status.CONFLICT, outcome.status)
        assertArrayEquals(mine, source.readBytes())
        assertArrayEquals(theirs, dest.readBytes())
    }

    @Test
    fun notEnoughSpaceLeavesTheSourceUntouched() {
        val source = source()
        val dest = dest()
        free = 0

        val outcome = migrator().migrate(source, dest)

        assertEquals(ModelMigrator.Status.NO_SPACE, outcome.status)
        assertTrue(source.exists())
        assertFalse(dest.exists())
        assertFalse(ModelFolderFiles.copyPartFor(dest).exists())
    }

    @Test
    fun aCopyThatReadsBackDifferentIsDroppedAndTheSourceKept() {
        val bytes = modelBytes()
        val source = source(bytes = bytes)
        val dest = dest()

        val outcome = migrator(hash = { "0".repeat(64) }).migrate(source, dest)

        assertEquals(ModelMigrator.Status.FAILED, outcome.status)
        assertArrayEquals(bytes, source.readBytes())
        assertFalse(dest.exists())
        assertFalse(ModelFolderFiles.copyPartFor(dest).exists())
        assertTrue(indexed.isEmpty())
    }

    @Test
    fun aSourceAlreadyGoneCountsAsMovedOnlyWhenTheCopyIsThere() {
        val missing = File(privateDir, "gone.gguf")

        assertEquals(ModelMigrator.Status.MISSING, migrator().migrate(missing, dest("gone.gguf")).status)

        val dest = dest("gone.gguf").also { it.parentFile!!.mkdirs(); it.writeBytes(modelBytes()) }
        assertEquals(ModelMigrator.Status.MOVED, migrator().migrate(missing, dest).status)
    }

    @Test
    fun killMidwayThroughTwoModelsEndsWithBothMovedOnceAndNothingLost() {
        val first = modelBytes(seed = 1)
        val second = modelBytes(seed = 5)
        val a = source("a.gguf", first)
        val b = source("b.gguf", second)

        migrator().migrate(a, dest("a.gguf"))
        migrator().migrate(b, dest("b.gguf")) { copied, _ -> if (copied > 0) throw IOException("killed") }
        // Restart: the app plans both again.
        val results = listOf(a to dest("a.gguf"), b to dest("b.gguf")).map { (s, d) -> migrator().migrate(s, d) }

        assertEquals(listOf(ModelMigrator.Status.MOVED, ModelMigrator.Status.MOVED), results.map { it.status })
        assertArrayEquals(first, dest("a.gguf").readBytes())
        assertArrayEquals(second, dest("b.gguf").readBytes())
        assertEquals(listOf("a.gguf", "b.gguf"), ModelFolderFiles.listModels(folder).map { it.name })
        assertTrue(dest("a.gguf").parentFile!!.listFiles()!!.none { ModelFolderFiles.isPartial(it.name) })
        assertTrue(privateDir.listFiles()!!.isEmpty())
    }
}
