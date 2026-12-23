package com.pocketpal.rag

import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.os.CancellationSignal
import android.os.ParcelFileDescriptor
import java.io.Closeable
import java.io.File

/** Finds the text in the picture of a page. */
interface PageTextReader : Closeable {
    fun read(picture: Bitmap): String

    /** Ends a running [read] early; comes from another thread. */
    fun stop()
}

/** Draws the pages of a PDF. */
interface PagePictures : Closeable {
    val pageCount: Int

    /** The page at [index] in black on white; the caller recycles the picture. */
    fun draw(index: Int): Bitmap
}

/** Reads the PDF pages that hold only a picture, for example a scan. Works offline. */
class PdfOcrExtractor(
    private val openPictures: (File) -> PagePictures = ::PdfPagePictures,
    private val openReader: () -> PageTextReader,
) {
    /** [pages] with the text found on those without any; a page where nothing is found stays empty. */
    fun fill(
        file: File,
        pages: List<String>,
        limits: DocumentTextExtractor.Limits,
        signal: CancellationSignal,
    ): List<String> {
        val empty = pages.indices.filter { pages[it].isBlank() }
        if (empty.isEmpty()) return pages
        val hasText = empty.size < pages.size
        if (empty.size > limits.maxScannedPages) {
            if (hasText) return pages
            throw DocumentTextException(
                DocumentTextError.TOO_MANY_PAGES,
                "More than ${limits.maxScannedPages} pages without text",
            )
        }
        return try {
            read(file, pages, empty, signal)
        } catch (e: DocumentTextException) {
            throw e
        } catch (e: Throwable) {
            // The text that is there still counts when a picture can't be read.
            if (!hasText) throw e
            pages
        }
    }

    private fun read(
        file: File,
        pages: List<String>,
        empty: List<Int>,
        signal: CancellationSignal,
    ): List<String> {
        val result = pages.toMutableList()
        openPictures(file).use { pictures ->
            openReader().use { reader ->
                signal.setOnCancelListener(reader::stop)
                try {
                    for (index in empty.filter { it < pictures.pageCount }) {
                        DocumentTextExtractor.checkStopped(signal)
                        val picture = pictures.draw(index)
                        try {
                            result[index] = DocumentTextExtractor.clean(reader.read(picture))
                        } finally {
                            picture.recycle()
                        }
                    }
                    // A stopped page gives only a part of its text.
                    DocumentTextExtractor.checkStopped(signal)
                } finally {
                    // Waits for a running stop, so it never reaches a closed reader.
                    signal.setOnCancelListener(null)
                }
            }
        }
        return result
    }

    companion object {
        /** The long side of a picture: small letters stay readable and it needs at most 10 MB. */
        const val MAX_SIDE = 1600

        /** Width and height of the picture for a page of this size. */
        internal fun pictureSize(width: Int, height: Int): Pair<Int, Int> {
            val scale = MAX_SIDE.toDouble() / maxOf(width, height, 1)
            fun side(length: Int) = (length * scale).toInt().coerceIn(1, MAX_SIDE)
            return side(width) to side(height)
        }
    }
}

/** The PDF pages as Android draws them. */
private class PdfPagePictures(file: File) : PagePictures {
    private val renderer = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY).let {
        try {
            PdfRenderer(it)
        } catch (e: Throwable) {
            it.close()
            throw e
        }
    }

    override val pageCount: Int get() = renderer.pageCount

    override fun draw(index: Int): Bitmap = renderer.openPage(index).use { page ->
        val (width, height) = PdfOcrExtractor.pictureSize(page.width, page.height)
        val picture = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        try {
            picture.eraseColor(Color.WHITE)
            page.render(picture, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
            picture
        } catch (e: Throwable) {
            picture.recycle()
            throw e
        }
    }

    override fun close() = renderer.close()
}
