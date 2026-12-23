package com.pocketpal.rag

import android.graphics.Bitmap
import android.os.CancellationSignal
import com.pocketpal.rag.DocumentTextExtractor.Limits
import com.pocketpal.rag.DocumentTextExtractor.MIME_PDF
import com.tom_roush.pdfbox.android.PDFBoxResourceLoader
import com.tom_roush.pdfbox.pdmodel.PDDocument
import com.tom_roush.pdfbox.pdmodel.PDPage
import com.tom_roush.pdfbox.pdmodel.PDPageContentStream
import com.tom_roush.pdfbox.pdmodel.font.PDType1Font
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.io.File
import java.io.IOException

/** Scanned PDF pages with a fake reader (#44). Tesseract itself needs a phone. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class PdfOcrExtractorTest {
    @get:Rule
    val tmp = TemporaryFolder()

    private val testLimits = Limits(minFreeHeapBytes = 0)
    private val signal = CancellationSignal()

    private inner class FakePictures(override val pageCount: Int) : PagePictures {
        val drawn = ArrayList<Int>()
        val pictures = ArrayList<Bitmap>()
        var closed = false

        override fun draw(index: Int): Bitmap {
            assertTrue("The picture before is still in memory", pictures.all { it.isRecycled })
            drawn.add(index)
            return Bitmap.createBitmap(8, 8, Bitmap.Config.ARGB_8888).also { pictures.add(it) }
        }

        override fun close() {
            closed = true
        }
    }

    private class FakeReader(private val texts: Iterator<() -> String>) : PageTextReader {
        var stops = 0
        var closed = false

        override fun read(picture: Bitmap): String {
            check(!picture.isRecycled)
            return texts.next()()
        }

        override fun stop() {
            check(!closed)
            stops++
        }

        override fun close() {
            closed = true
        }
    }

    private lateinit var pictures: FakePictures
    private lateinit var reader: FakeReader
    private var opened = 0

    private fun ocr(pageCount: Int, vararg texts: () -> String): PdfOcrExtractor {
        pictures = FakePictures(pageCount)
        reader = FakeReader(texts.iterator())
        return PdfOcrExtractor({ pictures.also { opened++ } }, { reader.also { opened++ } })
    }

    private fun PdfOcrExtractor.fill(vararg pages: String, limits: Limits = testLimits) =
        fill(File("scan.pdf"), pages.toList(), limits, signal)

    private fun pdf(vararg pages: String?): File = tmp.newFile("file.pdf").also { file ->
        PDDocument().use { document ->
            for (text in pages) {
                val page = PDPage()
                document.addPage(page)
                if (text == null) continue
                PDPageContentStream(document, page).use {
                    it.beginText()
                    it.setFont(PDType1Font.HELVETICA, 12f)
                    it.newLineAtOffset(72f, 700f)
                    it.showText(text)
                    it.endText()
                }
            }
            document.save(file)
        }
    }

    @Before
    fun setUp() {
        val app = RuntimeEnvironment.getApplication()
        if (!app.assets.list("com/tom_roush").isNullOrEmpty()) PDFBoxResourceLoader.init(app)
    }

    @Test
    fun `reads only the pages without text and keeps the page numbers`() {
        val ocr = ocr(4, { " Fatura\r\n" }, { "Toplam: 12" })
        val pages = DocumentTextExtractor.extractPages(
            pdf("Typed", null, "Also typed", null), MIME_PDF, testLimits, tmp.root, ocr, signal,
        )
        assertEquals(listOf("Typed", "Fatura", "Also typed", "Toplam: 12"), pages)
        assertEquals(listOf(1, 3), pictures.drawn)
        assertTrue(pictures.closed && reader.closed)
    }

    @Test
    fun `a PDF with text on every page starts nothing`() {
        val file = pdf("Typed", "Also typed")
        val pages = DocumentTextExtractor.extractPages(file, MIME_PDF, testLimits, tmp.root, ocr(2), signal)
        assertEquals(listOf("Typed", "Also typed"), pages)
        assertEquals(0, opened)
    }

    @Test
    fun `a page where nothing is found stays empty`() {
        assertEquals(listOf("", "Text", ""), ocr(3, { " \n" }, { "Text" }, { "" }).fill("", "", ""))
    }

    @Test
    fun `every picture is freed, also when a page can't be read`() {
        val ocr = ocr(3, { "A" }, { throw IOException("broken") })
        assertThrows(IOException::class.java) { ocr.fill("", "", "") }
        assertEquals(2, pictures.pictures.size)
        assertTrue(pictures.pictures.all { it.isRecycled })
        assertTrue(pictures.closed && reader.closed)
    }

    @Test
    fun `a failure keeps the text that is there`() {
        val broken = ocr(2, { throw UnsatisfiedLinkError("no library") })
        assertEquals(listOf("Typed", ""), broken.fill("Typed", ""))
    }

    @Test
    fun `stopping ends the page that is read and reads no other`() {
        val ocr = ocr(3, { "A" }, { signal.cancel(); "Half a pa" }, { "C" })
        val error = assertThrows(DocumentTextException::class.java) { ocr.fill("Typed", "", "", "") }
        assertEquals(DocumentTextError.STOPPED, error.error)
        assertEquals(1, reader.stops)
        assertEquals(listOf(1, 2), pictures.drawn)
        assertTrue(pictures.pictures.all { it.isRecycled })
        assertTrue(pictures.closed && reader.closed)
        // The reader is closed: a late stop must not reach it.
        signal.cancel()
    }

    @Test
    fun `a file that is stopped before its turn is not read`() {
        signal.cancel()
        val error = assertThrows(DocumentTextException::class.java) {
            DocumentTextExtractor.extractPages(pdf("Typed"), MIME_PDF, testLimits, tmp.root, ocr(1), signal)
        }
        assertEquals(DocumentTextError.STOPPED, error.error)
        assertEquals(0, opened)
    }

    @Test
    fun `too many scanned pages are refused before the work starts`() {
        val few = testLimits.copy(maxScannedPages = 2)
        val error = assertThrows(DocumentTextException::class.java) { ocr(3).fill("", "", "", limits = few) }
        assertEquals(DocumentTextError.TOO_MANY_PAGES, error.error)
        assertEquals(listOf("Typed", "", "", ""), ocr(4).fill("Typed", "", "", "", limits = few))
        assertEquals(0, opened)
    }

    @Test
    fun `the long side of a picture is 1600 pixels at most`() {
        assertEquals(1130 to 1600, PdfOcrExtractor.pictureSize(595, 842))
        assertEquals(1600 to 1130, PdfOcrExtractor.pictureSize(842, 595))
        assertEquals(1600 to 1600, PdfOcrExtractor.pictureSize(14_400, 14_400))
        assertEquals(1 to 1600, PdfOcrExtractor.pictureSize(1, 14_400))
        assertEquals(1 to 1, PdfOcrExtractor.pictureSize(0, 0))
    }
}
