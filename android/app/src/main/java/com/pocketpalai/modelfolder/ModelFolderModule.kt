package com.pocketpal.modelfolder

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import android.provider.DocumentsContract
import android.util.Log
import com.facebook.react.bridge.ActivityEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.bridge.WritableMap
import com.facebook.react.module.annotations.ReactModule
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.pocketpal.specs.NativeModelFolderSpec
import java.io.File
import java.io.InputStream
import java.util.concurrent.Executors

/**
 * The user-visible models folder (`Download/Mimir/models`): migration from private storage,
 * rescan and import, MediaStore indexing, "Show folder" and sharing. All file work runs on one
 * background thread, so a migration, a scan and an import never touch the folder at once.
 */
@ReactModule(name = NativeModelFolderSpec.NAME)
class ModelFolderModule(private val reactContext: ReactApplicationContext) :
    NativeModelFolderSpec(reactContext), ActivityEventListener {

    private val worker = Executors.newSingleThreadExecutor()
    private val prefs = reactContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private val hashCache = object : HashCache {
        override fun get(key: String): String? = prefs.getString(HASH_PREFIX + key, null)
        override fun put(key: String, sha256: String) {
            prefs.edit().putString(HASH_PREFIX + key, sha256).apply()
        }
    }
    private val indexer: (List<File>) -> Unit = { files -> ModelFolderStorage.index(reactContext, files) }
    private val journal = ImportJournal(File(reactContext.filesDir, "model-folder/import-journal.json"))
    private val importer = ModelImporter(journal, index = indexer)
    private val migrator = ModelMigrator(index = indexer)
    private val validator = ModelValidator(hashCache)
    private var pendingPick: Promise? = null

    init {
        reactContext.addActivityEventListener(this)
    }

    override fun addListener(eventName: String) = Unit

    override fun removeListeners(count: Double) = Unit

    override fun getInfo(promise: Promise) {
        val info = Arguments.createMap().apply {
            putBoolean("supported", isSupported())
            putString("path", root().path)
            putString("relativePath", ModelFolderFiles.RELATIVE_PATH)
            val tree = grantedTree()
            putBoolean("folderGranted", tree != null)
            putBoolean(
                "modelsFolderGranted",
                tree?.authority == EXTERNAL_STORAGE_AUTHORITY &&
                    DocumentsContract.getTreeDocumentId(tree) == FOLDER_DOC_ID,
            )
        }
        promise.resolve(info)
    }

    override fun migrateModels(items: ReadableArray, promise: Promise) {
        if (!isSupported()) return promise.resolve(Arguments.createArray())
        val pairs = (0 until items.size()).mapNotNull { i ->
            val item = items.getMap(i) ?: return@mapNotNull null
            val source = item.getString("source") ?: return@mapNotNull null
            val destination = item.getString("destination") ?: return@mapNotNull null
            source to destination
        }
        worker.execute {
            val results = Arguments.createArray()
            pairs.forEachIndexed { index, (source, destination) ->
                val throttle = Throttle()
                val outcome = try {
                    requireInRoot(File(destination))
                    migrator.migrate(File(source), File(destination)) { copied, total ->
                        if (throttle.ready()) emitProgress("migrate", index, pairs.size, File(source).name, copied, total)
                    }
                } catch (e: Exception) {
                    ModelMigrator.Outcome(ModelMigrator.Status.FAILED, e.message ?: e.javaClass.simpleName)
                }
                Log.i(TAG, "Migration of ${File(source).name}: ${outcome.status.code}")
                results.pushMap(
                    Arguments.createMap().apply {
                        putString("source", source)
                        putString("destination", destination)
                        putString("status", outcome.status.code)
                        outcome.error?.let { putString("error", it) }
                    },
                )
            }
            emitProgress("migrate", pairs.size, pairs.size, "", 0, 0)
            promise.resolve(results)
        }
    }

    override fun scanFolder(fullCheck: Boolean, skipPaths: ReadableArray, promise: Promise) {
        if (!isSupported()) return promise.resolve(Arguments.createArray())
        val skip = strings(skipPaths)
        worker.execute {
            try {
                importer.recover()
                val results = Arguments.createArray()
                ModelFolderFiles.listModels(root()).filter { it.path !in skip }.forEach { file ->
                    val result = validator.validate(file, fullCheck)
                    results.pushMap(scanned(file.path, file.length(), result.status.code, result.sha256, null))
                }
                promise.resolve(results)
            } catch (e: Exception) {
                promise.reject("E_MODEL_FOLDER_SCAN", e.message, e)
            }
        }
    }

    override fun pickFolder(promise: Promise) {
        val activity = reactContext.currentActivity
        if (!isSupported() || activity == null) return promise.resolve(false)
        root().mkdirs()
        pendingPick?.resolve(false)
        pendingPick = promise
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).apply {
            addFlags(
                Intent.FLAG_GRANT_READ_URI_PERMISSION or
                    Intent.FLAG_GRANT_WRITE_URI_PERMISSION or
                    Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION,
            )
            putExtra(DocumentsContract.EXTRA_INITIAL_URI, folderDocumentUri())
        }
        try {
            activity.startActivityForResult(intent, PICK_FOLDER_REQUEST)
        } catch (e: ActivityNotFoundException) {
            pendingPick = null
            promise.resolve(false)
        }
    }

    override fun onActivityResult(activity: Activity, requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode != PICK_FOLDER_REQUEST) return
        val promise = pendingPick ?: return
        pendingPick = null
        val uri = data?.data
        if (resultCode != Activity.RESULT_OK || uri == null) return promise.resolve(false)
        try {
            reactContext.contentResolver.takePersistableUriPermission(
                uri,
                Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION,
            )
            prefs.edit().putString(TREE_KEY, uri.toString()).apply()
            promise.resolve(true)
        } catch (e: SecurityException) {
            Log.w(TAG, "Folder grant was not persistable: $e")
            promise.resolve(false)
        }
    }

    override fun onNewIntent(intent: Intent) = Unit

    override fun importFromFolder(skipPaths: ReadableArray, promise: Promise) {
        val tree = grantedTree()
        if (!isSupported() || tree == null) return promise.resolve(Arguments.createArray())
        val skip = strings(skipPaths)
        worker.execute {
            try {
                importer.recover()
                val treeDocId = DocumentsContract.getTreeDocumentId(tree)
                val inModelsFolder = treeDocId == FOLDER_DOC_ID
                val documents = TreeWalker(tree).list()
                val sidecars = documents.filter { ModelFolderFiles.isSidecar(it.relativePath) }
                    .associateBy { it.relativePath.dropLast(ModelFolderFiles.SIDECAR_SUFFIX.length) }
                val models = documents.filter { ModelFolderFiles.isListedModel(it.name) }
                val results = Arguments.createArray()
                models.forEachIndexed { index, doc ->
                    val destination = if (inModelsFolder) {
                        File(root(), doc.relativePath)
                    } else {
                        File(File(root(), "local"), doc.relativePath)
                    }
                    requireInRoot(destination)
                    // Own files in the folder are read by path; only foreign ones need importing.
                    if (destination.path in skip || ModelFolderFiles.canOpen(destination)) return@forEachIndexed
                    val throttle = Throttle()
                    val outcome = importer.adopt(doc, sidecars[doc.relativePath], destination, inModelsFolder) { copied, total ->
                        if (throttle.ready()) emitProgress("import", index, models.size, doc.name, copied, total)
                    }
                    Log.i(TAG, "Import of ${doc.name}: ${outcome.status.code}")
                    results.pushMap(
                        scanned(destination.path, doc.length, outcome.status.code, outcome.sha256, outcome.error),
                    )
                }
                emitProgress("import", models.size, models.size, "", 0, 0)
                promise.resolve(results)
            } catch (e: Exception) {
                promise.reject("E_MODEL_FOLDER_IMPORT", e.message, e)
            }
        }
    }

    override fun indexFiles(paths: ReadableArray, promise: Promise) {
        ModelFolderStorage.index(reactContext, strings(paths).map(::File))
        promise.resolve(true)
    }

    override fun openFolder(promise: Promise) {
        val activity = reactContext.currentActivity ?: return promise.resolve(false)
        promise.resolve(openModelFolder(root(), activity::startActivity))
    }

    override fun shareFile(path: String, title: String, promise: Promise) {
        val file = File(path)
        if (!file.isFile) return promise.resolve(false)
        MediaScannerConnection.scanFile(reactContext, arrayOf(path), null) { _, uri ->
            val activity = reactContext.currentActivity
            if (uri == null || activity == null) return@scanFile promise.resolve(false)
            val send = Intent(Intent.ACTION_SEND).apply {
                type = "application/octet-stream"
                putExtra(Intent.EXTRA_STREAM, uri)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            activity.runOnUiThread {
                try {
                    activity.startActivity(Intent.createChooser(send, title))
                    promise.resolve(true)
                } catch (e: ActivityNotFoundException) {
                    promise.resolve(false)
                }
            }
        }
    }

    override fun invalidate() {
        reactContext.removeActivityEventListener(this)
        worker.shutdown()
        super.invalidate()
    }

    private fun isSupported() = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R

    private fun root(): File = ModelFolderStorage.root()

    private fun requireInRoot(file: File) {
        val rootPath = root().canonicalPath + File.separator
        require(file.canonicalPath.startsWith(rootPath)) { "Not in the models folder" }
    }

    private fun grantedTree(): Uri? {
        val stored = prefs.getString(TREE_KEY, null)?.let(Uri::parse) ?: return null
        val held = reactContext.contentResolver.persistedUriPermissions.any { it.uri == stored && it.isReadPermission }
        return if (held) stored else null
    }

    private fun strings(array: ReadableArray): Set<String> =
        (0 until array.size()).mapNotNull { array.getString(it) }.toSet()

    private fun scanned(path: String, size: Long, status: String, sha256: String?, error: String?): WritableMap =
        Arguments.createMap().apply {
            putString("path", path)
            putDouble("size", size.toDouble())
            putString("status", status)
            sha256?.let { putString("sha256", it) }
            error?.let { putString("error", it) }
        }

    private fun emitProgress(phase: String, index: Int, total: Int, name: String, bytes: Long, totalBytes: Long) {
        val params = Arguments.createMap().apply {
            putString("phase", phase)
            putInt("index", index)
            putInt("total", total)
            putString("name", name)
            putDouble("bytes", bytes.toDouble())
            putDouble("totalBytes", totalBytes.toDouble())
        }
        if (!reactContext.hasActiveReactInstance()) return
        reactContext
            .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
            .emit(PROGRESS_EVENT, params)
    }

    private class Throttle {
        private var last = 0L
        fun ready(): Boolean {
            val now = SystemClock.elapsedRealtime()
            if (now - last < PROGRESS_INTERVAL_MS) return false
            last = now
            return true
        }
    }

    /** A document under the granted tree, read through the Storage Access Framework. */
    private inner class TreeDocument(
        val uri: Uri,
        override val name: String,
        override val length: Long,
        val relativePath: String,
    ) : ForeignFile {
        override fun open(): InputStream =
            reactContext.contentResolver.openInputStream(uri) ?: throw java.io.FileNotFoundException(name)

        override fun delete(): Boolean =
            try {
                DocumentsContract.deleteDocument(reactContext.contentResolver, uri)
            } catch (e: Exception) {
                Log.w(TAG, "Could not remove $name: $e")
                false
            }
    }

    private inner class TreeWalker(private val tree: Uri) {
        fun list(): List<TreeDocument> {
            val out = mutableListOf<TreeDocument>()
            walk(DocumentsContract.getTreeDocumentId(tree), "", 0, out)
            return out
        }

        private fun walk(parentId: String, prefix: String, depth: Int, out: MutableList<TreeDocument>) {
            if (depth > MAX_DEPTH) return
            val children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, parentId)
            val columns = arrayOf(
                DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                DocumentsContract.Document.COLUMN_MIME_TYPE,
                DocumentsContract.Document.COLUMN_SIZE,
            )
            reactContext.contentResolver.query(children, columns, null, null, null)?.use { cursor ->
                while (cursor.moveToNext()) {
                    val id = cursor.getString(0) ?: continue
                    val name = cursor.getString(1) ?: continue
                    // A name with a separator could point outside the folder; skip it.
                    if (name.contains('/') || name == "." || name == "..") continue
                    val relative = if (prefix.isEmpty()) name else "$prefix/$name"
                    if (cursor.getString(2) == DocumentsContract.Document.MIME_TYPE_DIR) {
                        walk(id, relative, depth + 1, out)
                    } else {
                        val uri = DocumentsContract.buildDocumentUriUsingTree(tree, id)
                        out += TreeDocument(uri, name, if (cursor.isNull(3)) 0 else cursor.getLong(3), relative)
                    }
                }
            }
        }
    }

    companion object {
        private const val TAG = "ModelFolderModule"
        private const val PREFS = "model_folder"
        private const val TREE_KEY = "tree_uri"
        private const val HASH_PREFIX = "sha256:"
        private const val PICK_FOLDER_REQUEST = 5101
        private const val PROGRESS_INTERVAL_MS = 500L
        private const val MAX_DEPTH = 6
        const val PROGRESS_EVENT = "onModelFolderProgress"
        private const val EXTERNAL_STORAGE_AUTHORITY = "com.android.externalstorage.documents"
        private const val FOLDER_DOC_ID = "primary:${ModelFolderFiles.RELATIVE_PATH}"

        private fun folderDocumentUri(): Uri = DocumentsContract.buildDocumentUri(EXTERNAL_STORAGE_AUTHORITY, FOLDER_DOC_ID)

        internal fun openModelFolder(root: File, launch: (Intent) -> Unit): Boolean {
            try {
                if (!root.isDirectory && !root.mkdirs() && !root.isDirectory) return false
            } catch (_: SecurityException) {
                return false
            }
            // Android Files already has provider access. Mimir may have no URI
            // grant to delegate, even when it owns the files by path.
            val directory = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(folderDocumentUri(), DocumentsContract.Document.MIME_TYPE_DIR)
                // Files otherwise restores its last location after Back, even for the same URI.
                addFlags(Intent.FLAG_ACTIVITY_NEW_DOCUMENT or Intent.FLAG_ACTIVITY_MULTIPLE_TASK)
            }
            // Prefer system Files. Other file managers must receive the same exact URI.
            for (handler in listOf("com.google.android.documentsui", "com.android.documentsui", null)) {
                try {
                    launch(Intent(directory).setPackage(handler))
                    return true
                } catch (_: ActivityNotFoundException) {
                } catch (_: SecurityException) {
                }
            }
            return false
        }
    }
}
