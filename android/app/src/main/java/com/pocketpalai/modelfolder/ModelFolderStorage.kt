package com.pocketpal.modelfolder

import android.content.Context
import android.media.MediaScannerConnection
import android.os.Environment
import java.io.File

/** Where the visible models folder lives on this device, and how its files reach MediaStore. */
object ModelFolderStorage {
    @Suppress("DEPRECATION")
    fun root(): File =
        File(
            Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS),
            ModelFolderFiles.FOLDER_IN_DOWNLOADS,
        )

    /** Tells MediaStore about new, renamed or deleted files in shared storage so MTP shows them at once. */
    @Suppress("DEPRECATION")
    fun index(context: Context, files: List<File>) {
        val shared = Environment.getExternalStorageDirectory().path + File.separator
        val paths = files.map { it.path }.filter { it.startsWith(shared) }
        if (paths.isEmpty()) return
        MediaScannerConnection.scanFile(context.applicationContext, paths.toTypedArray(), null, null)
    }
}
