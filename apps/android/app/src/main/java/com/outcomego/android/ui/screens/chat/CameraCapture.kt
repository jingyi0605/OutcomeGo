package com.outcomego.android.ui.screens.chat

import android.Manifest
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.Settings
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import com.outcomego.android.R
import com.outcomego.android.ui.designsystem.SpatialTheme
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

private const val CAMERA_DIRECTORY = "camera"
private const val CAMERA_FILE_MAX_AGE_MS = 24L * 60 * 60 * 1000

/** Starts a photo capture, asking for the camera permission first when it is not granted yet. */
internal class CameraCapture(val start: () -> Unit)

/**
 * Camera flow for the composer: request CAMERA, let the system camera write a JPEG into the app
 * cache through [FileProvider], then hand the resulting `content://` URI to [onCaptured] so it goes
 * through the same upload path as a picked file.
 */
@Composable
internal fun rememberCameraCapture(onCaptured: (String) -> Unit): CameraCapture {
    val context = LocalContext.current
    // Survives the activity being recreated while the camera app is in front.
    var pendingUri by rememberSaveable { mutableStateOf<String?>(null) }
    var permissionDenied by remember { mutableStateOf(false) }

    val takePicture = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { saved ->
        val uri = pendingUri
        pendingUri = null
        if (uri == null) return@rememberLauncherForActivityResult
        if (saved) onCaptured(uri) else discardCapture(context, uri)
    }

    fun launchCamera() {
        val uri = try {
            createCaptureUri(context)
        } catch (_: Exception) {
            Toast.makeText(context, R.string.chat_camera_unavailable, Toast.LENGTH_SHORT).show()
            return
        }
        pendingUri = uri.toString()
        try {
            takePicture.launch(uri)
        } catch (_: ActivityNotFoundException) {
            pendingUri = null
            discardCapture(context, uri.toString())
            Toast.makeText(context, R.string.chat_camera_unavailable, Toast.LENGTH_SHORT).show()
        }
    }

    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) launchCamera() else permissionDenied = true
    }

    if (permissionDenied) {
        val colors = SpatialTheme.colors
        AlertDialog(
            onDismissRequest = { permissionDenied = false },
            title = { Text(stringResource(R.string.chat_camera_permission_title)) },
            text = { Text(stringResource(R.string.chat_camera_permission_message)) },
            confirmButton = {
                TextButton(onClick = {
                    permissionDenied = false
                    context.startActivity(
                        Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null))
                            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                    )
                }) { Text(stringResource(R.string.chat_camera_open_settings), color = colors.accent) }
            },
            dismissButton = {
                TextButton(onClick = { permissionDenied = false }) {
                    Text(stringResource(R.string.login_cancel), color = colors.accent)
                }
            },
        )
    }

    return CameraCapture(start = {
        val granted = ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) ==
            PackageManager.PERMISSION_GRANTED
        if (granted) launchCamera() else permission.launch(Manifest.permission.CAMERA)
    })
}

private fun createCaptureUri(context: Context): Uri {
    val directory = File(context.cacheDir, CAMERA_DIRECTORY).apply { mkdirs() }
    val cutoff = System.currentTimeMillis() - CAMERA_FILE_MAX_AGE_MS
    directory.listFiles()?.filter { it.lastModified() < cutoff }?.forEach { it.delete() }
    val stamp = SimpleDateFormat("yyyyMMdd_HHmmss_SSS", Locale.US).format(Date())
    val file = File(directory, "IMG_$stamp.jpg")
    return FileProvider.getUriForFile(context, "${context.packageName}.files", file)
}

private fun discardCapture(context: Context, uri: String) {
    val name = Uri.parse(uri).lastPathSegment ?: return
    File(File(context.cacheDir, CAMERA_DIRECTORY), name).delete()
}
