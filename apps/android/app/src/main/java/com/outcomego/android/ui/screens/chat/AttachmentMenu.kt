package com.outcomego.android.ui.screens.chat

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.AttachFile
import androidx.compose.material.icons.outlined.Extension
import androidx.compose.material.icons.outlined.Image
import androidx.compose.material.icons.outlined.PhotoCamera
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.DpOffset
import androidx.compose.ui.unit.dp
import com.outcomego.android.R
import com.outcomego.android.ui.designsystem.SpatialTheme

/** What the user picked in the composer's + menu. */
internal enum class AttachmentSource { Camera, Photos, Files, Plugins }

/**
 * The composer's + menu: camera, photo library, files and (when available) plugins.
 * Anchored to the + button so it opens above the composer, matching the iOS tray's order.
 */
@Composable
internal fun AttachmentMenu(
    expanded: Boolean,
    onDismiss: () -> Unit,
    onSelect: (AttachmentSource) -> Unit,
    showPlugins: Boolean,
) {
    val colors = SpatialTheme.colors
    DropdownMenu(
        expanded = expanded,
        onDismissRequest = onDismiss,
        shape = RoundedCornerShape(28.dp),
        containerColor = colors.canvasElevated,
        tonalElevation = 0.dp,
        shadowElevation = 12.dp,
        offset = DpOffset(0.dp, (-8).dp),
        modifier = Modifier.widthIn(min = 200.dp).testTag("attachment-menu"),
    ) {
        AttachmentMenuRow(Icons.Outlined.PhotoCamera, R.string.chat_attach_camera, "attach-camera") {
            onSelect(AttachmentSource.Camera)
        }
        AttachmentMenuRow(Icons.Outlined.Image, R.string.chat_attach_photos, "attach-photos") {
            onSelect(AttachmentSource.Photos)
        }
        AttachmentMenuRow(Icons.Outlined.AttachFile, R.string.chat_attach_files, "attach-files") {
            onSelect(AttachmentSource.Files)
        }
        if (showPlugins) {
            AttachmentMenuRow(Icons.Outlined.Extension, R.string.chat_attach_plugins, "attach-plugins") {
                onSelect(AttachmentSource.Plugins)
            }
        }
    }
}

@Composable
private fun AttachmentMenuRow(
    icon: ImageVector,
    label: Int,
    tag: String,
    onClick: () -> Unit,
) {
    val colors = SpatialTheme.colors
    Row(
        modifier = Modifier
            .defaultMinSize(minHeight = 64.dp)
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 8.dp)
            .testTag(tag),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        Box(
            Modifier
                .size(48.dp)
                .clip(CircleShape)
                .background(colors.glassSubtle),
            contentAlignment = Alignment.Center,
        ) {
            Icon(icon, contentDescription = null, tint = colors.textPrimary, modifier = Modifier.size(24.dp))
        }
        Text(
            stringResource(label),
            style = MaterialTheme.typography.bodyLarge,
            color = colors.textPrimary,
        )
    }
}
