package com.pocketpal.rag

import com.pocketpal.rag.DocumentTextExtractor.Limits
import com.pocketpal.rag.DocumentTextExtractor.MIME_DOCX
import com.pocketpal.rag.DocumentTextExtractor.MIME_PDF
import com.tom_roush.pdfbox.android.PDFBoxResourceLoader
import com.tom_roush.pdfbox.pdmodel.PDDocument
import com.tom_roush.pdfbox.pdmodel.PDPage
import com.tom_roush.pdfbox.pdmodel.PDPageContentStream
import com.tom_roush.pdfbox.pdmodel.encryption.AccessPermission
import com.tom_roush.pdfbox.pdmodel.encryption.StandardProtectionPolicy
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
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.function.BiFunction
import java.util.zip.Deflater
import java.util.zip.DeflaterOutputStream
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

/** The fonts and glyph names of PdfBox: from the assets of the app, or from the class path without them. */
private fun usePdfBoxFiles() {
    val app = RuntimeEnvironment.getApplication()
    if (!app.assets.list("com/tom_roush").isNullOrEmpty()) PDFBoxResourceLoader.init(app)
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class DocumentTextExtractorTest {
    @get:Rule
    val tmp = TemporaryFolder()

    /** The heap of the test run is not the subject here, only in its own test. */
    private val limits = Limits(minFreeHeapBytes = 0)

    @Before
    fun setUp() = usePdfBoxFiles()

    private fun read(file: File, mime: String, limits: Limits = this.limits) =
        DocumentTextExtractor.extractPages(file, mime, limits, tmp.root)

    private fun errorOf(file: File, mime: String, limits: Limits = this.limits): DocumentTextError =
        assertThrows(DocumentTextException::class.java) { read(file, mime, limits) }.error

    // PDF

    /** 1 page per item, 1 line per line of the item; null is a page without any content. */
    private fun pdf(vararg pages: String?, change: (PDDocument) -> Unit = {}): File {
        val file = File(tmp.root, "file.pdf")
        PDDocument().use { document ->
            pages.forEach { text ->
                val page = PDPage().also(document::addPage)
                if (text != null) {
                    PDPageContentStream(document, page).use { content ->
                        content.beginText()
                        content.setFont(PDType1Font.HELVETICA, 12f)
                        content.newLineAtOffset(72f, 700f)
                        text.lines().forEach {
                            content.showText(it)
                            content.newLineAtOffset(0f, -15f)
                        }
                        content.endText()
                    }
                }
            }
            change(document)
            document.save(file)
        }
        return file
    }

    private fun lock(document: PDDocument, owner: String, user: String, bits: Int = 128) =
        document.protect(
            StandardProtectionPolicy(owner, user, AccessPermission().apply { setCanExtractContent(false) })
                .apply { encryptionKeyLength = bits },
        )

    /** A PDF written by hand; the reader finds its objects without a table of their places. */
    private fun rawPdf(vararg objects: String, trailer: String = ""): File {
        val body = objects.withIndex().joinToString("") { (i, text) -> "${i + 1} 0 obj\n$text\nendobj\n" }
        return File(tmp.root, "raw.pdf").apply {
            writeText("%PDF-1.4\n${body}trailer\n<</Root 1 0 R $trailer>>\n%%EOF\n", Charsets.ISO_8859_1)
        }
    }

    @Test
    fun aPdfGivesTheTextOfEachPage() {
        val file = pdf("First page\nSecond line", "Page two", "The end")
        assertEquals(listOf("First page\nSecond line", "Page two", "The end"), read(file, MIME_PDF))
    }

    @Test
    fun aPageWithoutTextKeepsItsNumber() {
        assertEquals(listOf("", "Two", "", "Four", ""), read(pdf(null, "Two", "", "Four", null), MIME_PDF))
    }

    @Test
    fun aScannedPdfGivesOnlyEmptyPages() {
        assertEquals(listOf("", ""), read(pdf(null, ""), MIME_PDF))
    }

    @Test
    fun aPdfWithOnlyAnOwnerPasswordGivesItsText() {
        for (bits in listOf(40, 128, 256)) {
            assertEquals(listOf("Open"), read(pdf("Open") { lock(it, "owner", "", bits) }, MIME_PDF))
        }
    }

    @Test
    fun aPdfThatNeedsAPasswordIsProtected() {
        assertEquals(DocumentTextError.PROTECTED, errorOf(pdf("Secret") { lock(it, "a", "b") }, MIME_PDF))
    }

    @Test
    fun aPdfLockedWithACertificateOrAnUnknownSchemeIsProtected() {
        assertEquals(DocumentTextError.PROTECTED, errorOf(certificatePdf(), MIME_PDF))
        assertEquals(DocumentTextError.PROTECTED, errorOf(certificatePdf("Shop.Lock"), MIME_PDF))
    }

    private fun certificatePdf(filter: String = "Adobe.PubSec") = rawPdf(
        "<</Type/Catalog/Pages 2 0 R>>",
        "<</Type/Pages/Kids[3 0 R]/Count 1>>",
        "<</Type/Page/Parent 2 0 R/MediaBox[0 0 9 9]>>",
        "<</Filter/$filter/SubFilter/adbe.pkcs7.s4/V 2/Length 128/Recipients[(x)]>>",
        "<</Title(Locked)>>",
        // This file has no xref table, and PdfBox then only takes a trailer that names both /Root and /Info.
        trailer = "/Info 5 0 R/Encrypt 4 0 R/ID[(a)(a)]",
    )

    /** The app has no BouncyCastle (see `build.gradle`), but this test run has it for Robolectric. */
    @Test
    fun protectedPdfsNeedNoBouncyCastle() {
        val app = WithoutBouncyCastle(javaClass.classLoader!!)

        @Suppress("UNCHECKED_CAST")
        val probe = app.loadClass(Probe::class.java.name).getDeclaredConstructor().newInstance()
            as BiFunction<File, File, String>
        assertThrows(ClassNotFoundException::class.java) {
            app.loadClass("org.bouncycastle.jce.provider.BouncyCastleProvider")
        }
        for (bits in listOf(40, 128, 256)) {
            assertEquals("[Open]", probe.apply(pdf("Open") { lock(it, "owner", "", bits) }, tmp.root))
        }
        assertEquals("PROTECTED", probe.apply(pdf("Secret") { lock(it, "a", "b") }, tmp.root))
        assertEquals("PROTECTED", probe.apply(certificatePdf(), tmp.root))
    }

    class Probe : BiFunction<File, File, String> {
        override fun apply(file: File, tempDir: File): String {
            usePdfBoxFiles()
            return try {
                DocumentTextExtractor.extractPages(file, MIME_PDF, Limits(minFreeHeapBytes = 0), tempDir).toString()
            } catch (e: DocumentTextException) {
                e.error.name
            }
        }
    }

    /** Loads the reader and PdfBox a 2nd time, with BouncyCastle missing as in the app. */
    private class WithoutBouncyCastle(parent: ClassLoader) : ClassLoader(parent) {
        override fun loadClass(name: String, resolve: Boolean): Class<*> {
            if (name.startsWith("org.bouncycastle.")) throw ClassNotFoundException(name)
            if (OWN.none(name::startsWith)) return super.loadClass(name, resolve)
            return findLoadedClass(name) ?: run {
                val bytes = parent.getResourceAsStream(name.replace('.', '/') + ".class")?.use { it.readBytes() }
                    ?: throw ClassNotFoundException(name)
                defineClass(name, bytes, 0, bytes.size)
            }
        }

        private companion object {
            val OWN = listOf("com.pocketpal.rag.", "com.tom_roush.")
        }
    }

    @Test
    fun aDamagedPdfHasItsOwnError() {
        val whole = pdf("Text").readBytes()
        val file = File(tmp.root, "bad.pdf")
        for (bytes in listOf(ByteArray(0), "no pdf".toByteArray(), whole.copyOf(60), ByteArray(5_000) { 7 })) {
            file.writeBytes(bytes)
            assertEquals(DocumentTextError.DAMAGED, errorOf(file, MIME_PDF))
        }
    }

    @Test
    fun aPdfNestedWithoutEndIsDamaged() {
        val file = rawPdf("<</Type/Catalog/Pages 2 0 R/X ${"[".repeat(200_000)}>>", "<</Type/Pages/Kids[]/Count 0>>")
        assertEquals(DocumentTextError.DAMAGED, errorOf(file, MIME_PDF))
    }

    @Test
    fun aPdfThatUnpacksToALotIsTooLarge() {
        val packed = ByteArrayOutputStream()
        DeflaterOutputStream(packed, Deflater(Deflater.BEST_COMPRESSION)).use { out ->
            repeat(40) { out.write(ByteArray(1024 * 1024) { ' '.code.toByte() }) }
        }
        val file = rawPdf(
            "<</Type/Catalog/Pages 2 0 R>>",
            "<</Type/Pages/Kids[3 0 R]/Count 1>>",
            "<</Type/Page/Parent 2 0 R/MediaBox[0 0 9 9]/Contents 4 0 R>>",
            "<</Filter/FlateDecode/Length ${packed.size()}>>stream\n" +
                String(packed.toByteArray(), Charsets.ISO_8859_1) + "\nendstream",
        )
        assertTrue(file.length() < 1024 * 1024)
        val small = limits.copy(maxUnpackedPdfBytes = 16L * 1024 * 1024)
        assertEquals(DocumentTextError.TOO_LARGE, errorOf(file, MIME_PDF, small))
    }

    @Test
    fun aPdfHasLimitsForPagesAndText() {
        val file = pdf("12345", "12345", "12345")
        assertEquals(3, read(file, MIME_PDF, limits.copy(maxPages = 3)).size)
        assertEquals(DocumentTextError.TOO_MANY_PAGES, errorOf(file, MIME_PDF, limits.copy(maxPages = 2)))
        assertEquals(3, read(file, MIME_PDF, limits.copy(maxCharsPerPage = 5, maxCharsTotal = 15)).size)
        assertEquals(DocumentTextError.TOO_MUCH_TEXT, errorOf(file, MIME_PDF, limits.copy(maxCharsPerPage = 4)))
        assertEquals(DocumentTextError.TOO_MUCH_TEXT, errorOf(file, MIME_PDF, limits.copy(maxCharsTotal = 14)))
    }

    @Test
    fun timeAndMemoryHaveLimits() {
        val file = pdf("Text")
        assertEquals(DocumentTextError.TOO_SLOW, errorOf(file, MIME_PDF, limits.copy(maxMillis = -1)))
        val noRoom = limits.copy(minFreeHeapBytes = Long.MAX_VALUE)
        assertEquals(DocumentTextError.NO_MEMORY, errorOf(file, MIME_PDF, noRoom))
    }

    // DOCX

    private fun docx(document: String, relations: String? = null, part: String = "word/document.xml"): File {
        val file = File(tmp.root, "file.docx")
        ZipOutputStream(file.outputStream()).use { zip ->
            fun put(name: String, text: String) {
                zip.putNextEntry(ZipEntry(name))
                zip.write(text.toByteArray())
                zip.closeEntry()
            }
            relations?.let { put("_rels/.rels", it) }
            put(part, document)
        }
        return file
    }

    private fun word(body: String, before: String = "") = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>$before" +
        "<w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\" " +
        "xmlns:mc=\"http://schemas.openxmlformats.org/markup-compatibility/2006\"><w:body>$body</w:body></w:document>"

    private fun p(text: String) = "<w:p><w:r><w:t>$text</w:t></w:r></w:p>"

    private fun pagesOf(body: String) = read(docx(word(body)), MIME_DOCX)

    private val pageBreak = "<w:p><w:r><w:br w:type=\"page\"/></w:r></w:p>"
    private val drawn = "<w:lastRenderedPageBreak/>"

    @Test
    fun aDocxGivesItsTextInOrder() {
        val body = "<w:p><w:pPr><w:tabs><w:tab w:val=\"left\"/></w:tabs></w:pPr><w:r><w:rPr><w:b/></w:rPr>" +
            "<w:t>Fish &amp; </w:t></w:r><w:r><w:t>chips</w:t><w:tab/><w:t>5</w:t><w:br/><w:t>£</w:t></w:r></w:p>"
        assertEquals(listOf("Fish & chips\t5\n£\nLast"), pagesOf(body + p("Last")))
    }

    @Test
    fun tablesAndListsKeepTheirTextAndOrder() {
        fun row(vararg cells: String) =
            "<w:tr>${cells.joinToString("") { "<w:tc>${if (it.isEmpty()) "<w:p/>" else p(it)}</w:tc>" }}</w:tr>"
        val list = listOf("one", "two").joinToString("") {
            "<w:p><w:pPr><w:numPr><w:numId w:val=\"1\"/></w:numPr></w:pPr><w:r><w:t>$it</w:t></w:r></w:p>"
        }
        val table = "<w:tbl><w:tblPr/>${row("Name", "Age")}${row("", "7")}</w:tbl>"
        assertEquals(listOf("Before\nName\tAge\n\t7\none\ntwo"), pagesOf(p("Before") + table + list))
    }

    @Test
    fun aDocxPageEndsAtItsPageBreaks() {
        assertEquals(listOf("A", "B"), pagesOf(p("A") + pageBreak + p("B")))
        assertEquals(listOf("A", "", "B"), pagesOf(p("A") + pageBreak + pageBreak + p("B")))
        assertEquals(listOf("A", "B"), pagesOf(p("A") + "<w:p><w:r>$drawn<w:t>B</w:t></w:r></w:p>"))
        val before = "<w:p><w:pPr><w:pageBreakBefore/></w:pPr><w:r><w:t>B</w:t></w:r></w:p>"
        assertEquals(listOf("A", "B"), pagesOf(p("A") + before))
        assertEquals(listOf("B"), pagesOf(before))
        assertEquals(listOf("A\nB"), pagesOf(p("A") + before.replace("Before/", "Before w:val=\"0\"/")))
    }

    @Test
    fun aPageBreakThatWordAlsoDrewCountsOnce() {
        val next = "<w:p><w:r>$drawn<w:t>B</w:t></w:r></w:p>"
        assertEquals(listOf("A", "B"), pagesOf(p("A") + pageBreak + next))
        assertEquals(listOf("A", "", "B"), pagesOf(p("A") + pageBreak + "<w:p><w:r>$drawn</w:r></w:p>" + next))
    }

    @Test
    fun deletedAndDoubledTextIsLeftOut() {
        val body = "<w:p><w:del><w:r><w:delText>old</w:delText></w:r></w:del>" +
            "<w:moveFrom><w:r><w:t>moved</w:t></w:r></w:moveFrom><w:ins><w:r><w:t>new</w:t></w:r></w:ins>" +
            "<w:r><mc:AlternateContent><mc:Choice><w:t> box</w:t></mc:Choice>" +
            "<mc:Fallback><w:t> box</w:t></mc:Fallback></mc:AlternateContent></w:r></w:p>"
        assertEquals(listOf("new box"), pagesOf(body))
    }

    @Test
    fun theMainPartMayHaveAnotherName() {
        val relations = "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">" +
            "<Relationship Id=\"r1\" Target=\"/word/document2.xml\" " +
            "Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\"/></Relationships>"
        assertEquals(listOf("A"), read(docx(word(p("A")), relations, "word/document2.xml"), MIME_DOCX))
    }

    @Test
    fun entitiesOfADocxAreNeverRead() {
        val secret = File(tmp.root, "secret.txt").apply { writeText("secret") }
        val outside = "<!DOCTYPE d [<!ENTITY x SYSTEM \"${secret.toURI()}\">]>"
        val inside = "<!DOCTYPE d [<!ENTITY x \"many\">]>"
        for (type in listOf(outside, inside)) {
            assertEquals(DocumentTextError.DAMAGED, errorOf(docx(word(p("&x;"), type)), MIME_DOCX))
        }
    }

    @Test
    fun aDocxHasLimitsForPagesTextAndUnpackedSize() {
        val file = docx(word(p("12345") + pageBreak + p("12345")))
        assertEquals(DocumentTextError.TOO_MANY_PAGES, errorOf(file, MIME_DOCX, limits.copy(maxPages = 1)))
        assertEquals(DocumentTextError.TOO_MUCH_TEXT, errorOf(file, MIME_DOCX, limits.copy(maxCharsTotal = 9)))
        assertEquals(DocumentTextError.UNSAFE_ARCHIVE, errorOf(file, MIME_DOCX, limits.copy(maxPartBytes = 99)))
        val dense = docx(word(p("x") + " ".repeat(8 * 1024 * 1024)))
        assertTrue(dense.length() < 64 * 1024)
        assertEquals(DocumentTextError.UNSAFE_ARCHIVE, errorOf(dense, MIME_DOCX))
    }

    @Test
    fun aDamagedDocxHasItsOwnError() {
        val whole = docx(word(p("Text"))).readBytes()
        val file = File(tmp.root, "bad.docx")
        for (bytes in listOf(ByteArray(0), "no zip".toByteArray(), whole.copyOf(whole.size / 2))) {
            file.writeBytes(bytes)
            assertEquals(DocumentTextError.DAMAGED, errorOf(file, MIME_DOCX))
        }
        assertEquals(DocumentTextError.DAMAGED, errorOf(docx("<a/>", part = "other.xml"), MIME_DOCX))
        assertEquals(DocumentTextError.DAMAGED, errorOf(docx(word(p("A")).dropLast(30)), MIME_DOCX))
    }

    @Test
    fun aDocxWithAPasswordIsProtectedAndAnOldDocIsUnsupported() {
        val magic = byteArrayOf(-48, -49, 17, -32, -95, -79, 26, -31)
        val file = File(tmp.root, "old.docx")
        file.writeBytes(magic + ByteArray(70_000) + "EncryptedPackage".toByteArray(Charsets.UTF_16LE))
        assertEquals(DocumentTextError.PROTECTED, errorOf(file, MIME_DOCX))
        file.writeBytes(magic + ByteArray(70_000))
        assertEquals(DocumentTextError.UNSUPPORTED, errorOf(file, MIME_DOCX))
    }

    // Both

    @Test
    fun aMissingLargeOrUnknownFileHasItsOwnError() {
        assertEquals(DocumentTextError.MISSING, errorOf(File(tmp.root, "none.pdf"), MIME_PDF))
        assertEquals(DocumentTextError.MISSING, errorOf(tmp.root, MIME_DOCX))
        val file = pdf("Text")
        assertEquals(DocumentTextError.UNSUPPORTED, errorOf(file, "image/png"))
        assertEquals(DocumentTextError.UNSUPPORTED, errorOf(docx("<workbook/>"), MIME_DOCX))
        val size = file.length()
        assertEquals(listOf("Text"), read(file, MIME_PDF, limits.copy(maxFileBytes = size)))
        assertEquals(DocumentTextError.TOO_LARGE, errorOf(file, MIME_PDF, limits.copy(maxFileBytes = size - 1)))
    }

    @Test
    fun textIsSafeForJavaScript() {
        assertEquals("a\nb\nc\td", DocumentTextExtractor.clean(" a\r\nb\rc\td\u0000\u0007 \n"))
        assertEquals("\uD83D\uDE00\uFFFD", DocumentTextExtractor.clean("\uD83D\uDE00\uD83D"))
    }
}
