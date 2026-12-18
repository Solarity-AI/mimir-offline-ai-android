package com.pocketpal.modelfolder

import android.content.ActivityNotFoundException
import android.content.Intent
import android.provider.DocumentsContract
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
class OpenModelFolderTest {
    @get:Rule
    val tmp = TemporaryFolder()
    private val folder get() = File(tmp.root, ModelFolderFiles.RELATIVE_PATH)

    private fun assertExactFolder(intent: Intent) {
        assertEquals(Intent.ACTION_VIEW, intent.action)
        assertEquals(DocumentsContract.Document.MIME_TYPE_DIR, intent.type)
        assertEquals("com.android.externalstorage.documents", intent.data?.authority)
        assertEquals("primary:Download/Mimir/models", DocumentsContract.getDocumentId(intent.data!!))
        assertEquals(0, intent.flags and Intent.FLAG_GRANT_READ_URI_PERMISSION)
        assertTrue(intent.flags and Intent.FLAG_ACTIVITY_NEW_DOCUMENT != 0)
        assertTrue(intent.flags and Intent.FLAG_ACTIVITY_MULTIPLE_TASK != 0)
    }

    @Test
    fun createsMissingDirectoryAndReopensTheSameLocation() {
        repeat(2) {
            assertTrue(ModelFolderModule.openModelFolder(folder) { intent ->
                assertTrue(folder.isDirectory)
                assertExactFolder(intent)
            })
        }
    }

    @Test
    fun unavailableFileManagersNeverRedirectToDownloads() {
        val attempts = mutableListOf<Intent>()
        assertFalse(ModelFolderModule.openModelFolder(folder) { intent ->
            attempts += intent
            if (attempts.size == 1) throw SecurityException()
            throw ActivityNotFoundException()
        })
        assertTrue(attempts.isNotEmpty())
        assertEquals(setOf(Intent.ACTION_VIEW), attempts.map { it.action }.toSet())
        attempts.forEach(::assertExactFolder)
    }

    @Test
    fun anotherFileManagerCanOpenTheSameDirectoryWhenSystemFilesIsMissing() {
        val attempts = mutableListOf<Intent>()
        assertTrue(ModelFolderModule.openModelFolder(folder) { intent ->
            attempts += intent
            if (intent.`package` != null) throw ActivityNotFoundException()
        })
        assertTrue(attempts.size > 1)
        attempts.forEach(::assertExactFolder)
    }

    @Test
    fun noLaunchWhenDirectoryCannotBeCreated() {
        folder.parentFile!!.mkdirs()
        folder.writeText("a file occupies the folder path")
        assertFalse(ModelFolderModule.openModelFolder(folder) { error("not a directory") })
    }
}
