package com.pocketpal.rag

import android.content.Context
import android.graphics.Bitmap
import com.googlecode.tesseract.android.TessBaseAPI
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.util.zip.CRC32

/** Tesseract with the language files from the assets of the app. It never uses the network. */
class TesseractPageReader(context: Context) : PageTextReader {
    private val api: TessBaseAPI

    init {
        val folder = languageFolder(File(context.noBackupFilesDir, "tesseract")) { context.assets.open(it) }
        api = TessBaseAPI()
        if (!api.init(folder.path, LANGUAGES.joinToString("+"), TessBaseAPI.OEM_LSTM_ONLY)) {
            api.recycle()
            throw IOException("The text recognition did not start")
        }
        api.pageSegMode = TessBaseAPI.PageSegMode.PSM_AUTO
    }

    override fun read(picture: Bitmap): String {
        api.setImage(picture)
        try {
            // Does the work and can be stopped; getUTF8Text alone can't.
            api.getHOCRText(0)
            return api.utF8Text.orEmpty()
        } finally {
            api.clear()
        }
    }

    override fun stop() = api.stop()

    override fun close() = api.recycle()

    companion object {
        /** The same names as `ocrLanguages` in `app/build.gradle`. */
        private val LANGUAGES = listOf("eng", "tur")

        /** Changes with the language files, so that an update of the app replaces them. */
        private const val FILES_VERSION = "87416418"

        /**
         * Tesseract reads its files from a folder, not from the assets: they are copied 1 time, and
         * again when a copy is broken. [open] gives a file of the assets.
         */
        internal fun languageFolder(root: File, open: (String) -> InputStream): File {
            val folder = File(root, FILES_VERSION)
            root.listFiles()?.filter { it != folder }?.forEach { it.deleteRecursively() }
            val data = File(folder, "tessdata")
            if (!data.isDirectory && !data.mkdirs()) throw IOException("No folder for the language files")
            for (language in LANGUAGES) {
                val target = File(data, "$language.traineddata")
                val asset = "tessdata/${target.name}"
                if (target.isFile && checksum(target.inputStream()) == checksum(open(asset))) continue
                target.delete()
                val part = File(data, "${target.name}.part")
                open(asset).use { input ->
                    part.outputStream().use { input.copyTo(it) }
                }
                if (!part.renameTo(target)) throw IOException("A language file was not saved")
            }
            return folder
        }

        private fun checksum(file: InputStream): Long = file.use {
            val sum = CRC32()
            val buffer = ByteArray(DEFAULT_BUFFER_SIZE)
            var count = it.read(buffer)
            while (count >= 0) {
                sum.update(buffer, 0, count)
                count = it.read(buffer)
            }
            sum.value
        }
    }
}
