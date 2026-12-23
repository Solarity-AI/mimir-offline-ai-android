package com.pocketpal.rag

import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.module.annotations.ReactModule
import com.pocketpal.specs.NativeVectorIndexSpec
import java.io.File
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException

/**
 * JS entry to the vector index of imported documents (src/specs/NativeVectorIndex.ts). All work runs
 * on one background thread, so a write, a search and a delete never touch a file at once.
 */
@ReactModule(name = NativeVectorIndexSpec.NAME)
class VectorIndexModule(reactContext: ReactApplicationContext) :
    NativeVectorIndexSpec(reactContext) {

    private val worker = Executors.newSingleThreadExecutor()
    private val store = VectorIndexStore(File(reactContext.filesDir, "rag"))

    override fun getName(): String = NativeVectorIndexSpec.NAME

    override fun writeIndex(docId: String, dim: Double, vectorsFlat: ReadableArray, promise: Promise) {
        answer(promise) {
            // Each number goes from the bridge array straight into the file buffer.
            store.write(docId, dim.toInt(), vectorsFlat.size()) { vectorsFlat.getDouble(it).toFloat() }
            null
        }
    }

    override fun search(docIds: ReadableArray, queryVector: ReadableArray, topK: Double, promise: Promise) {
        answer(promise) {
            val ids = (0 until docIds.size()).map { docIds.getString(it).orEmpty() }
            val query = FloatArray(queryVector.size()) { queryVector.getDouble(it).toFloat() }
            val matches = Arguments.createArray()
            for (match in store.search(ids, query, topK.toInt())) {
                matches.pushMap(
                    Arguments.createMap().apply {
                        putString("docId", match.docId)
                        putInt("index", match.index)
                        putDouble("score", match.score)
                    },
                )
            }
            matches
        }
    }

    override fun deleteIndex(docId: String, promise: Promise) {
        answer(promise) { store.delete(docId) }
    }

    override fun invalidate() {
        worker.shutdown()
        super.invalidate()
    }

    /** Runs [work] on the background thread and settles [promise] with its result or its error code. */
    private fun answer(promise: Promise, work: () -> Any?) {
        try {
            worker.execute {
                try {
                    promise.resolve(work())
                } catch (e: VectorIndexException) {
                    promise.reject(e.code, e.message, e)
                } catch (e: Exception) {
                    // A value in an array that is not a number.
                    promise.reject(VectorIndexException.INPUT, e.message, e)
                }
            }
        } catch (e: RejectedExecutionException) {
            promise.reject(VectorIndexException.IO, "The app is closing", e)
        }
    }
}
