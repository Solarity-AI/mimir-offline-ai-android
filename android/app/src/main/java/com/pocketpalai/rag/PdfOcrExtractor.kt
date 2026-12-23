package com.pocketpal.rag

import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.os.CancellationSignal
import android.os.ParcelFileDescriptor
import android.util.Log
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
    /**
     * [pages] with the text found on those without any, and on the [scans] with only a few typed
     * words, for example a stamp. A page where nothing new is found stays as it is.
     */
    fun fill(
        file: File,
        pages: List<String>,
        limits: DocumentTextExtractor.Limits,
        signal: CancellationSignal,
        scans: Set<Int> = emptySet(),
    ): List<String> {
        val empty = pages.indices.filter { pages[it].isBlank() }
        if (empty.size > limits.maxScannedPages) {
            if (empty.size < pages.size) return pages
            throw DocumentTextException(
                DocumentTextError.TOO_MANY_PAGES,
                "More than ${limits.maxScannedPages} pages without text",
            )
        }
        val stamped = scans.filter { pages[it].length in 1..MAX_STAMP_CHARS }.sorted()
        val unread = (empty + stamped.take(limits.maxScannedPages - empty.size)).sorted()
        if (unread.isEmpty()) return pages
        val result = pages.toMutableList()
        try {
            read(file, result, unread, signal)
        } catch (e: Throwable) {
            DocumentTextExtractor.checkStopped(signal)
            // The text that is there still counts when a picture can't be read.
            if (result.all { it.isBlank() }) throw e
        }
        return result
    }

    /** Adds the text of the [unread] pages to [result]; at the end it throws the first failure. */
    private fun read(file: File, result: MutableList<String>, unread: List<Int>, signal: CancellationSignal) {
        var failure: Throwable? = null
        openPictures(file).use { pictures ->
            recognize(openReader).use { reader ->
                signal.setOnCancelListener(reader::stop)
                try {
                    for (index in unread.filter { it < pictures.pageCount }) {
                        DocumentTextExtractor.checkStopped(signal)
                        try {
                            val found = DocumentTextExtractor.clean(readPage(pictures, index, reader))
                            result[index] = join(result[index], found)
                        } catch (e: Throwable) {
                            // A bad page costs only its own text.
                            Log.w(TAG, "Page ${index + 1} was not read", e)
                            failure = failure ?: e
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
        failure?.let { throw it }
    }

    private fun readPage(pictures: PagePictures, index: Int, reader: PageTextReader): String {
        val picture = pictures.draw(index)
        return try {
            recognize { reader.read(picture) }
        } finally {
            picture.recycle()
        }
    }

    /** The picture of a page shows its [typed] words too: on a slide often only those, on a scan with a stamp more. */
    private fun join(typed: String, found: String): String {
        if (typed.isBlank()) return found
        val known = words(typed).toSet()
        val words = words(found)
        // Up to 1 new word of 3 is taken for a typed word that was misread.
        if (words.count { it !in known } * 3 <= words.size) return typed
        // The words of a stamp are small and easy to misread, so the typed ones stay.
        return if (typed in found) found else "$typed\n$found"
    }

    private fun words(text: String): List<String> = WORD.findAll(text).map { it.value.lowercase() }.toList()

    /** When the text recognition fails, the file is fine: the phone may have no space for the language files. */
    private fun <T> recognize(work: () -> T): T = try {
        work()
    } catch (e: OutOfMemoryError) {
        throw e
    } catch (e: Throwable) {
        throw DocumentTextException(DocumentTextError.OCR_FAILED, "No text recognition: ${e.message}", e)
    }

    companion object {
        private const val TAG = "PdfOcrExtractor"

        /** A scan with more typed text than a stamp, a header and a page number has its text already. */
        private const val MAX_STAMP_CHARS = 400
        private val WORD = Regex("[\\p{L}\\p{Nd}]+")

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
