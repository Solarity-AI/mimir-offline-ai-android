package com.pocketpal.rag

import android.os.CancellationSignal
import android.util.Log
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.annotations.ReactModule
import com.pocketpal.specs.NativeDocumentTextSpec
import com.tom_roush.pdfbox.android.PDFBoxResourceLoader
import java.io.File
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors

/**
 * Reads the text of PDF and DOCX files for JavaScript. All work runs on one background thread, so
 * 2 large files never share the memory that the reader checks for.
 */
@ReactModule(name = NativeDocumentTextSpec.NAME)
class DocumentTextModule(private val reactContext: ReactApplicationContext) :
    NativeDocumentTextSpec(reactContext) {

    private val worker = Executors.newSingleThreadExecutor()
    private val ocr = PdfOcrExtractor { TesseractPageReader(reactContext) }

    /** The files that are read or wait for it, by their path. */
    private val reading = ConcurrentHashMap<String, CancellationSignal>()

    override fun extractPages(filePath: String, mimeType: String, promise: Promise) {
        val signal = CancellationSignal()
        reading[filePath] = signal
        worker.execute {
            try {
                // PdfBox keeps its fonts and glyph names in the assets of the app.
                if (!PDFBoxResourceLoader.isReady()) PDFBoxResourceLoader.init(reactContext)
                val pages = DocumentTextExtractor.extractPages(
                    File(filePath),
                    mimeType,
                    tempDir = reactContext.cacheDir,
                    ocr = ocr,
                    signal = signal,
                )
                val result = Arguments.createArray()
                pages.forEachIndexed { index, text ->
                    result.pushMap(
                        Arguments.createMap().apply {
                            putInt("page", index + 1)
                            putString("text", text)
                        },
                    )
                }
                promise.resolve(result)
            } catch (e: DocumentTextException) {
                Log.w(TAG, "No text: ${e.error}")
                promise.reject(e.error.code, e.message, e)
            } catch (e: Throwable) {
                // Also an Error: whatever a file does, the app goes on.
                Log.w(TAG, "No text", e)
                val error = if (e is OutOfMemoryError) DocumentTextError.NO_MEMORY else DocumentTextError.DAMAGED
                promise.reject(error.code, e.message, e)
            } finally {
                reading.remove(filePath, signal)
            }
        }
    }

    override fun stopReading(filePath: String) {
        reading[filePath]?.cancel()
    }

    override fun invalidate() {
        reading.values.forEach { it.cancel() }
        worker.shutdown()
        super.invalidate()
    }

    private companion object {
        const val TAG = "DocumentTextModule"
    }
}
