package com.pocketpal.rag

import android.content.Context
import android.graphics.Bitmap
import com.googlecode.tesseract.android.TessBaseAPI
import java.io.File
import java.io.IOException

/** Tesseract with the language files from the assets of the app. It never uses the network. */
class TesseractPageReader(context: Context) : PageTextReader {
    private val api: TessBaseAPI

    init {
        val folder = languageFolder(context)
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

    private companion object {
        /** The same names as `ocrLanguages` in `app/build.gradle`. */
        val LANGUAGES = listOf("eng", "tur")

        /** Changes with the language files, so that an update of the app replaces them. */
        const val FILES_VERSION = "87416418"

        /** Tesseract reads its files from a folder, not from the assets: they are copied 1 time. */
        fun languageFolder(context: Context): File {
            val root = File(context.noBackupFilesDir, "tesseract")
            val folder = File(root, FILES_VERSION)
            root.listFiles()?.filter { it != folder }?.forEach { it.deleteRecursively() }
            val data = File(folder, "tessdata")
            if (!data.isDirectory && !data.mkdirs()) throw IOException("No folder for the language files")
            for (language in LANGUAGES) {
                val target = File(data, "$language.traineddata")
                if (target.isFile) continue
                val part = File(data, "${target.name}.part")
                context.assets.open("tessdata/${target.name}").use { input ->
                    part.outputStream().use { input.copyTo(it) }
                }
                if (!part.renameTo(target)) throw IOException("A language file was not saved")
            }
            return folder
        }
    }
}
