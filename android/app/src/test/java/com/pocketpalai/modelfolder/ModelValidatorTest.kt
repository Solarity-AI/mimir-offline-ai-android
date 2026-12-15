package com.pocketpal.modelfolder

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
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
class ModelValidatorTest {
    @get:Rule
    val tmp = TemporaryFolder()

    private var hashes = 0
    private val cache = MemoryHashCache()
    private val validator = ModelValidator(cache) { file -> hashes++; sha(file.readBytes()) }

    private fun model(name: String = "m.gguf", bytes: ByteArray = modelBytes()) =
        File(tmp.root, name).also { it.writeBytes(bytes) }

    private fun sidecar(model: File, text: String) = ModelFolderFiles.sidecarFor(model).writeText(text)

    @Test
    fun aModelWithoutSidecarPassesOnItsMagic() {
        assertEquals(ModelValidator.Status.OK, validator.validate(model(), fullCheck = true).status)
        assertEquals(0, hashes)
    }

    @Test
    fun aFileWithoutTheMagicIsNotAModel() {
        val file = model(bytes = ByteArray(100) { 9 })
        assertEquals(ModelValidator.Status.NOT_MODEL, validator.validate(file, fullCheck = false).status)
    }

    @Test
    fun aMissingFileIsUnreadable() {
        assertEquals(ModelValidator.Status.UNREADABLE, validator.validate(File(tmp.root, "x.gguf"), true).status)
    }

    @Test
    fun theSidecarSizeMustMatch() {
        val file = model()
        sidecar(file, sidecarJson(file.length() - 1, null))
        assertEquals(ModelValidator.Status.SIZE_MISMATCH, validator.validate(file, fullCheck = false).status)
    }

    @Test
    fun aQuickCheckDoesNotHash() {
        val file = model()
        sidecar(file, sidecarJson(file.length(), "c".repeat(64)))

        val result = validator.validate(file, fullCheck = false)

        assertEquals(ModelValidator.Status.OK, result.status)
        assertEquals(0, hashes)
    }

    @Test
    fun aFullCheckCatchesAWrongHashAndAQuickCheckThenRemembersIt() {
        val file = model()
        sidecar(file, sidecarJson(file.length(), "c".repeat(64)))

        assertEquals(ModelValidator.Status.HASH_MISMATCH, validator.validate(file, fullCheck = true).status)
        assertEquals(ModelValidator.Status.HASH_MISMATCH, validator.validate(file, fullCheck = false).status)
        assertEquals(1, hashes)
    }

    @Test
    fun aMatchingHashIsCheckedOnce() {
        val bytes = modelBytes()
        val file = model(bytes = bytes)
        sidecar(file, sidecarJson(bytes.size.toLong(), sha(bytes).uppercase()))

        val first = validator.validate(file, fullCheck = true)
        val second = validator.validate(file, fullCheck = true)

        assertEquals(ModelValidator.Status.OK, first.status)
        assertTrue(first.hashChecked)
        assertEquals(ModelValidator.Status.OK, second.status)
        assertEquals(1, hashes)
    }

    @Test
    fun anUnreadableSidecarIsIgnored() {
        val file = model()
        sidecar(file, "not json")
        assertEquals(ModelValidator.Status.OK, validator.validate(file, fullCheck = true).status)
    }

    @Test
    fun sidecarParsingNormalisesTheHashAndSkipsJunk() {
        val parsed = ModelSidecar.parse(sidecarJson(42, "sha256:" + "D".repeat(64)))!!
        assertEquals("d".repeat(64), parsed.sha256)
        assertEquals(42L, parsed.sizeBytes)
        assertNull(ModelSidecar.parse("[1,2]"))
        assertNull(ModelSidecar.parse("{\"sha256\":\"short\"}")!!.sha256)
    }

    @Test
    fun listingSkipsPartialsSidecarsAndCopies() {
        val root = tmp.newFolder("models")
        File(root, "hf/a/r").mkdirs()
        listOf(
            "top.gguf",
            "top.gguf.json",
            "hf/a/r/nested.gguf",
            "hf/a/r/nested.gguf.part",
            "hf/a/r/other.gguf.copy.part",
            "notes.txt",
        ).forEach { File(root, it).writeBytes(modelBytes(10)) }

        val names = ModelFolderFiles.listModels(root).map { it.relativeTo(root).path }

        assertEquals(listOf("hf/a/r/nested.gguf", "top.gguf"), names)
    }
}
