package com.pocketpal.rag

import android.os.CancellationSignal
import com.tom_roush.pdfbox.contentstream.operator.Operator
import com.tom_roush.pdfbox.contentstream.operator.OperatorName
import com.tom_roush.pdfbox.cos.COSBase
import com.tom_roush.pdfbox.cos.COSName
import com.tom_roush.pdfbox.io.IOUtils
import com.tom_roush.pdfbox.io.MemoryUsageSetting
import com.tom_roush.pdfbox.io.RandomAccessBufferedFileInputStream
import com.tom_roush.pdfbox.io.RandomAccessRead
import com.tom_roush.pdfbox.io.ScratchFile
import com.tom_roush.pdfbox.pdfparser.PDFParser
import com.tom_roush.pdfbox.pdmodel.PDDocument
import com.tom_roush.pdfbox.pdmodel.PDPage
import com.tom_roush.pdfbox.pdmodel.encryption.InvalidPasswordException
import com.tom_roush.pdfbox.text.PDFTextStripper
import com.tom_roush.pdfbox.text.TextPosition
import java.io.File
import java.io.FilterInputStream
import java.io.IOException
import java.io.InputStream
import java.io.StringWriter
import java.util.zip.ZipFile

/** Why a document gave no text. The codes reach JavaScript, so they never change their meaning. */
enum class DocumentTextError(val code: String) {
    MISSING("E_DOCUMENT_MISSING"),
    UNSUPPORTED("E_DOCUMENT_UNSUPPORTED"),
    DAMAGED("E_DOCUMENT_DAMAGED"),
    PROTECTED("E_DOCUMENT_PROTECTED"),
    TOO_LARGE("E_DOCUMENT_TOO_LARGE"),
    TOO_MANY_PAGES("E_DOCUMENT_TOO_MANY_PAGES"),
    TOO_MUCH_TEXT("E_DOCUMENT_TOO_MUCH_TEXT"),
    UNSAFE_ARCHIVE("E_DOCUMENT_UNSAFE_ARCHIVE"),
    TOO_SLOW("E_DOCUMENT_TOO_SLOW"),
    NO_MEMORY("E_DOCUMENT_NO_MEMORY"),
    OCR_FAILED("E_DOCUMENT_OCR_FAILED"),
    STOPPED("E_DOCUMENT_STOPPED"),
}

class DocumentTextException(val error: DocumentTextError, message: String, cause: Throwable? = null) :
    Exception(message, cause)

/**
 * Reads the text of a PDF or DOCX file page by page. Works offline and knows nothing of React
 * Native. The file comes from anywhere, so every size has a limit and every failure ends in a
 * [DocumentTextException], also a missing class or a full memory.
 */
object DocumentTextExtractor {
    const val MIME_PDF = "application/pdf"
    const val MIME_DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"

    data class Limits(
        val maxFileBytes: Long = 100 * MB,
        val maxPages: Int = 3_000,
        /** Pages without text take seconds each, because their picture is read. */
        val maxScannedPages: Int = 300,
        /** For a PDF page; a DOCX without page breaks is 1 long page. */
        val maxCharsPerPage: Int = 200_000,
        val maxCharsTotal: Int = 5_000_000,
        /** What the compressed parts of a PDF may unpack to at any moment, on top of the file. */
        val maxUnpackedPdfBytes: Long = 64 * MB,
        /** The unpacked size of a part of a DOCX archive, and its ratio to the packed size. */
        val maxPartBytes: Long = 64 * MB,
        val maxPartRatio: Int = 200,
        val maxMillis: Long = 5 * 60_000,
        val minFreeHeapBytes: Long = 24 * MB,
    )

    /**
     * The text of each page; a page without text is an empty string, so the numbers stay right.
     * With [ocr] the picture of such a PDF page is read before, also of a scan with a typed stamp.
     * [signal] stops everything.
     */
    fun extractPages(
        file: File,
        mimeType: String,
        limits: Limits = Limits(),
        tempDir: File? = null,
        ocr: PdfOcrExtractor? = null,
        signal: CancellationSignal = CancellationSignal(),
    ): List<String> {
        if (mimeType != MIME_PDF && mimeType != MIME_DOCX) {
            throw DocumentTextException(DocumentTextError.UNSUPPORTED, "No reader for this type")
        }
        if (!file.isFile) throw DocumentTextException(DocumentTextError.MISSING, "No such file")
        if (file.length() > limits.maxFileBytes) {
            throw DocumentTextException(DocumentTextError.TOO_LARGE, "The file has ${file.length()} bytes")
        }
        return try {
            val guard = Guard(limits, signal)
            if (mimeType == MIME_PDF) {
                val (pages, scans) = readPdf(file, limits, guard, tempDir)
                ocr?.fill(file, pages, limits, signal, scans) ?: pages
            } else {
                readDocx(file, limits, guard)
            }
        } catch (e: DocumentTextException) {
            throw e
        } catch (e: InvalidPasswordException) {
            throw DocumentTextException(DocumentTextError.PROTECTED, "The file needs a password", e)
        } catch (e: OutOfMemoryError) {
            throw DocumentTextException(DocumentTextError.NO_MEMORY, "Out of memory", e)
        } catch (e: StackOverflowError) {
            throw DocumentTextException(DocumentTextError.DAMAGED, "Nested too deep", e)
        } catch (e: LinkageError) {
            // The app ships without BouncyCastle, which PdfBox needs for files locked with a certificate.
            val locked = mimeType == MIME_PDF && holds(file, "/Encrypt")
            val error = if (locked) DocumentTextError.PROTECTED else DocumentTextError.UNSUPPORTED
            throw DocumentTextException(error, describe(e), e)
        } catch (e: Exception) {
            throw DocumentTextException(errorFor(file, mimeType, e), describe(e), e)
        }
    }

    /** The text of each page, and which pages are a scan. */
    private fun readPdf(file: File, limits: Limits, guard: Guard, tempDir: File?): Pair<List<String>, Set<Int>> {
        val memory = MemoryUsageSetting
            .setupMixed(PDF_BYTES_IN_MEMORY, file.length() + limits.maxUnpackedPdfBytes)
            .setTempDir(tempDir)
        val source = GuardedSource(RandomAccessBufferedFileInputStream(file), guard)
        var scratch: ScratchFile? = null
        var document: PDDocument? = null
        try {
            scratch = ScratchFile(memory)
            val parser = PDFParser(source, "", scratch)
            parser.parse()
            document = parser.pdDocument
            if (document.numberOfPages > limits.maxPages) throw tooManyPages(limits)
            val reader = PdfPages(limits, guard)
            return reader.read(document) to reader.scans
        } finally {
            IOUtils.closeQuietly(document)
            IOUtils.closeQuietly(scratch)
            IOUtils.closeQuietly(source)
        }
    }

    private fun readDocx(file: File, limits: Limits, guard: Guard): List<String> =
        ZipFile(file).use { zip ->
            fun open(name: String): InputStream? {
                val entry = zip.getEntry(name) ?: return null
                val packed = if (entry.compressedSize >= 0) minOf(entry.compressedSize, file.length()) else file.length()
                return PartStream(zip.getInputStream(entry), packed, limits, guard)
            }
            val main = open(DocxPages.RELATIONS)?.use { DocxPages.mainPart(it) } ?: DocxPages.DEFAULT_MAIN_PART
            val part = open(main) ?: throw DocumentTextException(DocumentTextError.DAMAGED, "No main document part")
            part.use { DocxPages(limits).read(it) }
        }

    /** Tells a locked, too large or old-style file from a damaged one after its reader gave up. */
    private fun errorFor(file: File, mimeType: String, e: Exception): DocumentTextError = when {
        mimeType == MIME_PDF -> {
            val reason = e.message.orEmpty()
            when {
                PDF_LOCKS.any { it in reason } -> DocumentTextError.PROTECTED
                PDF_UNPACKED_TOO_MUCH in reason -> DocumentTextError.TOO_LARGE
                else -> DocumentTextError.DAMAGED
            }
        }
        !startsWith(file, OLE_MAGIC) -> DocumentTextError.DAMAGED
        // Office wraps a DOCX with a password in an old-style container, the format of a .doc file.
        holds(file, ENCRYPTED_PACKAGE) -> DocumentTextError.PROTECTED
        else -> DocumentTextError.UNSUPPORTED
    }

    private fun startsWith(file: File, magic: String): Boolean = try {
        file.inputStream().use { input ->
            val head = ByteArray(magic.length)
            input.read(head) == head.size && String(head, Charsets.ISO_8859_1) == magic
        }
    } catch (_: IOException) {
        false
    }

    /** True when the raw file holds [text], 1 byte per character. */
    private fun holds(file: File, text: String): Boolean {
        try {
            file.inputStream().use { input ->
                val buffer = ByteArray(SCAN_BYTES)
                var tail = ""
                var count = input.read(buffer)
                while (count >= 0) {
                    val chunk = tail + String(buffer, 0, count, Charsets.ISO_8859_1)
                    if (chunk.contains(text)) return true
                    tail = chunk.takeLast(text.length - 1)
                    count = input.read(buffer)
                }
            }
        } catch (_: IOException) {
            // Unreadable here too: the first error stands.
        }
        return false
    }

    private fun describe(e: Throwable): String = "${e.javaClass.simpleName}: ${e.message}"

    internal fun checkStopped(signal: CancellationSignal) {
        if (signal.isCanceled) throw DocumentTextException(DocumentTextError.STOPPED, "Stopped by the user")
    }

    internal fun tooManyPages(limits: Limits) =
        DocumentTextException(DocumentTextError.TOO_MANY_PAGES, "More than ${limits.maxPages} pages")

    internal fun tooMuchText(limit: Int) =
        DocumentTextException(DocumentTextError.TOO_MUCH_TEXT, "More than $limit characters")

    /** Line breaks as `\n`; no control characters or half surrogates, which break on the way to JavaScript. */
    internal fun clean(text: CharSequence): String {
        val out = StringBuilder(text.length)
        var i = 0
        while (i < text.length) {
            val c = text[i]
            val next = if (i + 1 < text.length) text[i + 1] else ' '
            when {
                c == '\r' -> {
                    out.append('\n')
                    if (next == '\n') i++
                }
                c == '\n' || c == '\t' -> out.append(c)
                c.isISOControl() -> Unit
                c.isHighSurrogate() && next.isLowSurrogate() -> {
                    out.append(c).append(next)
                    i++
                }
                c.isSurrogate() -> out.append('\uFFFD')
                else -> out.append(c)
            }
            i++
        }
        return out.trim().toString()
    }

    private const val MB = 1024L * 1024
    private const val PDF_BYTES_IN_MEMORY = 8 * MB
    private const val SCAN_BYTES = 64 * 1024

    /** What PdfBox says about a lock that no password opens, and about its full temporary file. */
    private val PDF_LOCKS = listOf("No security handler for filter", "not compatible with the document")
    private const val PDF_UNPACKED_TOO_MUCH = "Maximum allowed scratch file memory exceeded"

    /** A stream name in UTF-16, as the old-style container keeps it. */
    private val ENCRYPTED_PACKAGE = "EncryptedPackage".toList().joinToString("\u0000")
    private const val OLE_MAGIC = "\u00D0\u00CF\u0011\u00E0\u00A1\u00B1\u001A\u00E1"
}

/** Stops a hostile file before it takes all the time or memory of the app. */
internal class Guard(
    private val limits: DocumentTextExtractor.Limits,
    private val signal: CancellationSignal,
) {
    private val start = System.nanoTime()
    private var work = 0

    /** Cheap enough for every read: looks at the clock and the heap once per [CHECK_EVERY] units of work. */
    fun tick(units: Int = 1) {
        work += units
        if (work < CHECK_EVERY) return
        work = 0
        check()
    }

    fun check() {
        DocumentTextExtractor.checkStopped(signal)
        if ((System.nanoTime() - start) / 1_000_000 > limits.maxMillis) {
            throw DocumentTextException(DocumentTextError.TOO_SLOW, "Stopped after ${limits.maxMillis} ms")
        }
        if (freeHeap() >= limits.minFreeHeapBytes) return
        System.gc()
        if (freeHeap() < limits.minFreeHeapBytes) {
            throw DocumentTextException(DocumentTextError.NO_MEMORY, "Less than ${limits.minFreeHeapBytes} bytes free")
        }
    }

    private fun freeHeap(): Long = Runtime.getRuntime().run { maxMemory() - totalMemory() + freeMemory() }

    private companion object {
        const val CHECK_EVERY = 64 * 1024
    }
}

/** The PDF file for the parser, with the [guard] in every read. */
private class GuardedSource(private val source: RandomAccessRead, private val guard: Guard) :
    RandomAccessRead by source {
    override fun read(): Int {
        guard.tick()
        return source.read()
    }

    override fun read(b: ByteArray): Int = read(b, 0, b.size)

    override fun read(b: ByteArray, offset: Int, length: Int): Int {
        guard.tick(READ_WORK + length / READ_WORK)
        return source.read(b, offset, length)
    }

    override fun seek(position: Long) {
        guard.tick()
        source.seek(position)
    }

    override fun readFully(length: Int): ByteArray {
        // The length comes from the file: check it before the array is made.
        if (length < 0 || length > source.length() - source.position) throw IOException("Read past the end")
        guard.tick(READ_WORK)
        return source.readFully(length)
    }

    private companion object {
        const val READ_WORK = 16
    }
}

/** Collects the text of all pages in 1 run; asking for each page alone walks the page tree every time. */
private class PdfPages(private val limits: DocumentTextExtractor.Limits, private val guard: Guard) :
    PDFTextStripper() {
    private val pages = ArrayList<String>()

    /** The pages where 1 picture covers most of the page. */
    val scans = HashSet<Int>()
    private val text = StringWriter()
    private var charsOnPage = 0
    private var total = 0

    init {
        lineSeparator = "\n"
        pageEnd = "\n"
    }

    fun read(document: PDDocument): List<String> {
        writeText(document, text)
        // Pages without any content are counted but never processed.
        fillTo(currentPageNo)
        return pages
    }

    override fun processPage(page: PDPage) {
        guard.check()
        fillTo(currentPageNo - 1)
        charsOnPage = 0
        text.buffer.setLength(0)
        super.processPage(page)
        val cleaned = DocumentTextExtractor.clean(text.buffer)
        total += cleaned.length
        if (total > limits.maxCharsTotal) throw DocumentTextExtractor.tooMuchText(limits.maxCharsTotal)
        pages.add(cleaned)
    }

    override fun processTextPosition(text: TextPosition) {
        // The page is kept in memory, glyph by glyph, until it is complete.
        charsOnPage += maxOf(1, text.unicode?.length ?: 0)
        if (charsOnPage > limits.maxCharsPerPage) throw DocumentTextExtractor.tooMuchText(limits.maxCharsPerPage)
        guard.tick(GLYPH_WORK)
        super.processTextPosition(text)
    }

    override fun processOperator(operator: Operator, operands: MutableList<COSBase>) {
        guard.tick(GLYPH_WORK)
        if (drawsPicture(operator, operands) && coversPage()) scans.add(pages.size)
        super.processOperator(operator, operands)
    }

    private fun drawsPicture(operator: Operator, operands: List<COSBase>): Boolean = when (operator.name) {
        OperatorName.DRAW_OBJECT -> (operands.firstOrNull() as? COSName)?.let { resources.isImageXObject(it) } == true
        OperatorName.BEGIN_INLINE_IMAGE -> true
        else -> false
    }

    /** A picture is drawn in the square from 0 to 1, and the matrix puts this square on the page. */
    private fun coversPage(): Boolean {
        val corners = listOf(0f to 0f, 0f to 1f, 1f to 0f, 1f to 1f).map { (x, y) -> transformedPoint(x, y) }
        val page = currentPage.cropBox
        val width = minOf(corners.maxOf { it.x }, page.upperRightX) - maxOf(corners.minOf { it.x }, page.lowerLeftX)
        val height = minOf(corners.maxOf { it.y }, page.upperRightY) - maxOf(corners.minOf { it.y }, page.lowerLeftY)
        return width > 0 && height > 0 && width * height > MOST_OF_PAGE * page.width * page.height
    }

    private fun fillTo(count: Int) {
        if (count > limits.maxPages) throw DocumentTextExtractor.tooManyPages(limits)
        while (pages.size < count) pages.add("")
    }

    private companion object {
        const val GLYPH_WORK = 64

        /** Half a slide is 0.5; a scan inside the margins of an A4 page is about 0.57. */
        const val MOST_OF_PAGE = 0.55f
    }
}

/** A part of a DOCX archive as it unpacks: a small file can hold gigabytes. */
private class PartStream(
    input: InputStream,
    private val packedBytes: Long,
    private val limits: DocumentTextExtractor.Limits,
    private val guard: Guard,
) : FilterInputStream(input) {
    private var unpacked = 0L

    override fun read(): Int = super.read().also { if (it >= 0) count(1) }

    override fun read(b: ByteArray, off: Int, len: Int): Int =
        super.read(b, off, len).also { if (it > 0) count(it) }

    private fun count(bytes: Int) {
        unpacked += bytes
        val tooDense = unpacked > DENSE_FROM_BYTES && unpacked / limits.maxPartRatio > packedBytes
        if (tooDense || unpacked > limits.maxPartBytes) {
            throw DocumentTextException(DocumentTextError.UNSAFE_ARCHIVE, "A part unpacks to more than $unpacked bytes")
        }
        guard.tick(bytes)
    }

    private companion object {
        /** Small parts may be dense: a few empty table rows pack 100 to 1. */
        const val DENSE_FROM_BYTES = 1024 * 1024
    }
}
