package com.pocketpal.rag

import android.graphics.Bitmap
import android.os.CancellationSignal
import com.pocketpal.rag.DocumentTextExtractor.Limits
import com.pocketpal.rag.DocumentTextExtractor.MIME_PDF
import com.tom_roush.pdfbox.android.PDFBoxResourceLoader
import com.tom_roush.pdfbox.cos.COSName
import com.tom_roush.pdfbox.pdmodel.PDDocument
import com.tom_roush.pdfbox.pdmodel.PDPage
import com.tom_roush.pdfbox.pdmodel.PDPageContentStream
import com.tom_roush.pdfbox.pdmodel.PDResources
import com.tom_roush.pdfbox.pdmodel.common.PDRectangle
import com.tom_roush.pdfbox.pdmodel.font.PDType1Font
import com.tom_roush.pdfbox.pdmodel.graphics.color.PDDeviceGray
import com.tom_roush.pdfbox.pdmodel.graphics.form.PDFormXObject
import com.tom_roush.pdfbox.pdmodel.graphics.image.PDImageXObject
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

    private inner class FakePictures(override val pageCount: Int, val broken: Int = -1) : PagePictures {
        val drawn = ArrayList<Int>()
        val pictures = ArrayList<Bitmap>()
        var closed = false

        override fun draw(index: Int): Bitmap {
            assertTrue("The picture before is still in memory", pictures.all { it.isRecycled })
            drawn.add(index)
            check(index != broken) { "cannot load page" }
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

    /** Pages of 612 x 792 points: the text and what is drawn below it. `/Im1` is a picture, `/Form1` a form with it. */
    private fun picturePdf(vararg pages: Pair<String, String>): File = tmp.newFile("pictures.pdf").also { file ->
        PDDocument().use { document ->
            val picture = PDImageXObject(
                document, ByteArray(1).inputStream(), COSName.FLATE_DECODE, 1, 1, 8, PDDeviceGray.INSTANCE,
            )
            val form = PDFormXObject(document).apply {
                bBox = PDRectangle.LETTER
                resources = PDResources().apply { put(COSName.getPDFName("Im1"), picture) }
                stream.createOutputStream().use { it.write(FULL_PAGE.toByteArray()) }
            }
            for ((text, drawing) in pages) {
                val page = PDPage(PDRectangle.LETTER)
                page.resources = PDResources().apply {
                    put(COSName.getPDFName("Im1"), picture)
                    put(COSName.getPDFName("Form1"), form)
                }
                document.addPage(page)
                PDPageContentStream(document, page).use {
                    it.appendRawCommands("q $drawing Q\n")
                    it.beginText()
                    it.setFont(PDType1Font.HELVETICA, 12f)
                    it.newLineAtOffset(72f, 700f)
                    for (line in text.lines()) {
                        it.showText(line)
                        it.newLineAtOffset(0f, -14f)
                    }
                    it.endText()
                }
            }
            document.save(file)
        }
    }

    private fun extract(file: File, ocr: PdfOcrExtractor, limits: Limits = testLimits) =
        DocumentTextExtractor.extractPages(file, MIME_PDF, limits, tmp.root, ocr, signal)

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
    fun `a scan with a typed stamp is read and keeps the words of the stamp`() {
        val scans = listOf(
            FULL_PAGE,
            // Turned, and 1 side is outside of the page.
            "0 792 -700 0 612 0 cm /Im1 Do",
            // Inside the margins of a letter.
            "458 0 0 648 77 72 cm /Im1 Do",
            "/Form1 Do",
            "612 0 0 792 0 0 cm BI /W 1 /H 1 /BPC 8 /CS /G ID \u0001 EI",
        )
        val stamp = "Signed by A. Kaya"
        val letter = "Dear Ms. Ak, see you in May"
        val file = picturePdf(*scans.map { stamp to it }.toTypedArray())
        val ocr = ocr(5, { letter }, { "$letter\nSlgned bv A. Kaya" }, { "$stamp\n$letter" }, { "" }, { letter })
        assertEquals(
            listOf(
                "$stamp\n$letter",
                "$stamp\n$letter\nSlgned bv A. Kaya",
                "$stamp\n$letter",
                stamp,
                "$stamp\n$letter",
            ),
            extract(file, ocr),
        )
    }

    @Test
    fun `a slide whose picture shows only its typed words stays as typed`() {
        val slide = "Sales in 2026\nUp 12% in Ankara"
        val file = picturePdf(slide to FULL_PAGE, "Dear reader" to FULL_PAGE, "Dear reader" to FULL_PAGE)
        val ocr = ocr(
            3,
            { "SALES IN 2026\n| Up 12% in Ankora" },
            // 1 of 3 words is new, then 2 of 4.
            { "Dear reader, hello" },
            { "Hello again, dear reader" },
        )
        assertEquals(listOf(slide, "Dear reader", "Dear reader\nHello again, dear reader"), extract(file, ocr))
    }

    @Test
    fun `a slide with a small picture and a page with a lot of text are not read`() {
        val long = List(10) { "The text of this page is there in letters." }.joinToString("\n")
        val file = picturePdf(
            "Slide" to "200 0 0 150 300 300 cm /Im1 Do",
            "Half" to "306 0 0 792 306 0 cm /Im1 Do",
            "Mostly outside" to "1224 0 0 1584 400 500 cm /Im1 Do",
            "Many" to "200 0 0 260 0 0 cm /Im1 Do 1 0 0 1 1 0 cm /Im1 Do 1 0 0 1 1 1 cm /Im1 Do",
            long to FULL_PAGE,
        )
        assertEquals(listOf("Slide", "Half", "Mostly outside", "Many", long), extract(file, ocr(5)))
        assertEquals(0, opened)
    }

    @Test
    fun `pages without any text come before stamped scans when there are too many`() {
        val file = picturePdf("Signed" to FULL_PAGE, "Signed" to FULL_PAGE, "" to FULL_PAGE)
        val pages = extract(file, ocr(3, { "A" }, { "C" }), testLimits.copy(maxScannedPages = 2))
        assertEquals(listOf("Signed\nA", "Signed", "C"), pages)
    }

    @Test
    fun `every picture is freed, also when no page can be read`() {
        val ocr = ocr(2, { throw IOException("broken") }, { throw IOException("broken") })
        assertThrows(Exception::class.java) { ocr.fill("", "") }
        assertEquals(2, pictures.pictures.size)
        assertTrue(pictures.pictures.all { it.isRecycled })
        assertTrue(pictures.closed && reader.closed)
    }

    @Test
    fun `a page that can't be read costs only its own text`() {
        val typed = ocr(4, { "A" }, { throw OutOfMemoryError("full") }, { "C" })
        assertEquals(listOf("Typed", "A", "", "C"), typed.fill("Typed", "", "", ""))
        assertTrue(pictures.pictures.all { it.isRecycled })

        assertEquals(listOf("A", "", "C"), ocr(3, { "A" }, { throw IOException("broken") }, { "C" }).fill("", "", ""))

        val reader = FakeReader(listOf({ "A" }, { "C" }).iterator())
        val noPicture = PdfOcrExtractor({ FakePictures(3, broken = 1) }) { reader }
        assertEquals(listOf("A", "", "C"), noPicture.fill("", "", ""))
    }

    @Test
    fun `a text recognition that does not work is not called a damaged file`() {
        val scan = pdf(null)
        fun codeOf(ocr: PdfOcrExtractor) =
            assertThrows(DocumentTextException::class.java) { extract(scan, ocr) }.error.code
        fun codeOfStart(error: Throwable) = codeOf(PdfOcrExtractor({ FakePictures(1) }) { throw error })

        assertEquals("E_DOCUMENT_OCR_FAILED", codeOfStart(IOException("No space left on device")))
        assertEquals("E_DOCUMENT_OCR_FAILED", codeOfStart(UnsatisfiedLinkError("no library")))
        assertEquals("E_DOCUMENT_OCR_FAILED", codeOf(ocr(1, { throw IllegalStateException("no result") })))
        assertEquals("E_DOCUMENT_NO_MEMORY", codeOfStart(OutOfMemoryError("full")))
        // Here the file is the reason.
        assertEquals("E_DOCUMENT_DAMAGED", codeOf(PdfOcrExtractor({ throw IOException("not a PDF") }) { reader }))
        assertEquals("E_DOCUMENT_DAMAGED", codeOf(PdfOcrExtractor({ FakePictures(1, broken = 0) }) { reader }))
    }

    @Test
    fun `typed pages are kept when the text recognition does not start`() {
        val noStart = PdfOcrExtractor({ FakePictures(2) }) { throw IOException("No space left on device") }
        assertEquals(listOf("Typed", ""), noStart.fill("Typed", ""))
    }

    @Test
    fun `a broken language file is copied again and a good one is kept`() {
        val root = tmp.newFolder("tesseract")
        fun copy() = File(
            TesseractPageReader.languageFolder(root) { name -> "The letters of $name".byteInputStream() },
            "tessdata",
        )
        val english = File(copy(), "eng.traineddata")
        val turkish = File(copy(), "tur.traineddata")
        val right = "The letters of tessdata/tur.traineddata"
        assertEquals(right, turkish.readText())
        english.setLastModified(1_000_000)

        for (broken in listOf("", right.dropLast(3), right.replace('l', '?'))) {
            turkish.writeText(broken)
            copy()
            assertEquals(right, turkish.readText())
        }
        assertEquals(1_000_000, english.lastModified())
        assertEquals(setOf("eng.traineddata", "tur.traineddata"), turkish.parentFile!!.list()!!.toSet())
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

    private companion object {
        const val FULL_PAGE = "612 0 0 792 0 0 cm /Im1 Do"
    }
}
