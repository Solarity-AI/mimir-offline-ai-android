package com.pocketpal.rag

import org.xmlpull.v1.XmlPullParser
import org.xmlpull.v1.XmlPullParserException
import org.xmlpull.v1.XmlPullParserFactory
import java.io.InputStream

/**
 * The text of a DOCX main part. The format has no fixed pages: a page ends at a page break of the
 * writer or at the place where Word last drew a new page; without either the text is 1 page.
 */
internal class DocxPages(private val limits: DocumentTextExtractor.Limits) {
    private val pages = ArrayList<String>()
    private val page = StringBuilder()
    private var total = 0
    private var inText = false

    /** True until the page that starts after a page break of the writer has a drawn break or text. */
    private var afterBreak = false

    fun read(input: InputStream): List<String> {
        val parser = parserFor(input)
        parser.nextTag()
        if (parser.name != "document" || parser.namespace !in WORD) {
            throw DocumentTextException(DocumentTextError.UNSUPPORTED, "Not a Word document")
        }
        while (true) {
            when (parser.next()) {
                XmlPullParser.START_TAG -> start(parser)
                XmlPullParser.TEXT -> if (inText) add(parser.text)
                XmlPullParser.END_TAG -> end(parser)
                XmlPullParser.END_DOCUMENT -> break
            }
        }
        if (parser.depth > 0) throw XmlPullParserException("The document ends too early")
        endPage()
        return pages
    }

    private fun start(parser: XmlPullParser) {
        if (parser.namespace !in WORD) {
            // The text of a shape is there twice: once for new and once for old versions of Word.
            if (parser.name == "Fallback") skip(parser)
            return
        }
        when (parser.name) {
            "t" -> inText = true
            "tab" -> add("\t")
            "br" -> if (value(parser, "type") == "page") breakPage() else add("\n")
            "cr" -> add("\n")
            "noBreakHyphen" -> add("-")
            "lastRenderedPageBreak" -> drawnBreak()
            "pPr" -> if (startsNewPage(parser) && !onFreshPage()) breakPage()
            // Formatting, and text that was deleted or moved away with changes tracked.
            "rPr", "sectPr", "tblPr", "del", "moveFrom" -> skip(parser)
        }
    }

    private fun end(parser: XmlPullParser) {
        if (parser.namespace !in WORD) return
        when (parser.name) {
            "t" -> inText = false
            "p" -> add("\n")
            // Cells on 1 line with a tab between them, each row on its own line.
            "tc" -> {
                dropLast('\n')
                add("\t")
            }
            "tr" -> {
                dropLast('\t')
                add("\n")
            }
        }
    }

    private fun add(text: String) {
        total += text.length
        if (total > limits.maxCharsTotal) throw DocumentTextExtractor.tooMuchText(limits.maxCharsTotal)
        page.append(text)
    }

    private fun dropLast(char: Char) {
        if (page.endsWith(char)) page.setLength(page.length - 1)
    }

    private fun breakPage() {
        endPage()
        afterBreak = true
    }

    /** Word marks the new page again after a page break of the writer; that is 1 new page, not 2. */
    private fun drawnBreak() {
        if (!(afterBreak && page.isBlank())) endPage()
        afterBreak = false
    }

    private fun onFreshPage() = page.isBlank() && (afterBreak || pages.isEmpty())

    private fun endPage() {
        if (pages.size >= limits.maxPages) throw DocumentTextExtractor.tooManyPages(limits)
        pages.add(DocumentTextExtractor.clean(page))
        page.setLength(0)
    }

    /** Reads the paragraph properties to their end: true for "page break before". */
    private fun startsNewPage(parser: XmlPullParser): Boolean {
        val depth = parser.depth
        var found = false
        while (parser.next() != XmlPullParser.END_TAG || parser.depth > depth) {
            endsTooEarly(parser)
            if (parser.eventType == XmlPullParser.START_TAG && parser.name == "pageBreakBefore") {
                found = value(parser, "val") !in OFF
            }
        }
        return found
    }

    companion object {
        const val DEFAULT_MAIN_PART = "word/document.xml"
        const val RELATIONS = "_rels/.rels"
        private const val MAIN_PART_TYPE = "/officeDocument"
        private val WORD = setOf(
            "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
            "http://purl.oclc.org/ooxml/wordprocessingml/main",
        )
        private val OFF = setOf("0", "false", "off")

        /** The name of the main part, which some writers call something else than `word/document.xml`. */
        fun mainPart(relations: InputStream): String {
            val parser = parserFor(relations)
            while (parser.next() != XmlPullParser.END_DOCUMENT) {
                if (parser.eventType != XmlPullParser.START_TAG || parser.name != "Relationship") continue
                if (parser.getAttributeValue(null, "Type")?.endsWith(MAIN_PART_TYPE) != true) continue
                return parser.getAttributeValue(null, "Target")?.removePrefix("/") ?: DEFAULT_MAIN_PART
            }
            return DEFAULT_MAIN_PART
        }

        /** Never reads a DTD: entities, from the file or from outside, stay unknown and end the reading. */
        private fun parserFor(input: InputStream): XmlPullParser {
            val factory = XmlPullParserFactory.newInstance()
            factory.isNamespaceAware = true
            val parser = factory.newPullParser()
            parser.setFeature(XmlPullParser.FEATURE_PROCESS_DOCDECL, false)
            parser.setInput(input, null)
            return parser
        }

        /** The attribute [name] with or without its namespace. */
        private fun value(parser: XmlPullParser, name: String): String? =
            (0 until parser.attributeCount).firstOrNull { parser.getAttributeName(it) == name }
                ?.let(parser::getAttributeValue)

        private fun skip(parser: XmlPullParser) {
            val depth = parser.depth
            while (parser.next() != XmlPullParser.END_TAG || parser.depth > depth) endsTooEarly(parser)
        }

        private fun endsTooEarly(parser: XmlPullParser) {
            if (parser.eventType == XmlPullParser.END_DOCUMENT) {
                throw XmlPullParserException("The document ends too early")
            }
        }
    }
}
