package com.pat.app.holidayplanner.data.share

import android.content.Context
import android.content.Intent
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import com.pat.app.holidayplanner.MainActivity
import com.pat.app.holidayplanner.R
import com.pat.app.holidayplanner.domain.Circle

/** Must match the category in res/xml/shortcuts.xml, which is what ties a shortcut to sharing. */
private const val SHARE_CATEGORY = "com.pat.app.holidayplanner.category.SHARE_TO_CIRCLE"

private const val SHORTCUT_PREFIX = "circle:"

/**
 * Puts each circle in Android's share sheet as its own entry, so a link shared from another app
 * can be sent straight to "Slovenia" rather than to the app and then sorted out. Someone in a
 * single circle gets no entries: the plain app entry already means that circle.
 */
class ShareTargets(private val context: Context) {

    fun publish(circles: List<Circle>) {
        val shortcuts = circles.takeIf { it.size > 1 }.orEmpty()
            .take(ShortcutManagerCompat.getMaxShortcutCountPerActivity(context))
            .map { circle ->
                ShortcutInfoCompat.Builder(context, SHORTCUT_PREFIX + circle.id)
                    .setShortLabel(circle.name.ifBlank { context.getString(R.string.app_name) })
                    .setIcon(IconCompat.createWithResource(context, R.mipmap.ic_launcher))
                    .setCategories(setOf(SHARE_CATEGORY))
                    .setLongLived(true)
                    // Tapped from the launcher rather than the share sheet, it just opens the app.
                    .setIntent(Intent(context, MainActivity::class.java).setAction(Intent.ACTION_MAIN))
                    .build()
            }
        ShortcutManagerCompat.setDynamicShortcuts(context, shortcuts)
    }

    companion object {
        /** The circle a share was aimed at, when it came through one of the entries above. */
        fun circleOf(intent: Intent?): String? =
            intent?.getStringExtra(ShortcutManagerCompat.EXTRA_SHORTCUT_ID)
                ?.takeIf { it.startsWith(SHORTCUT_PREFIX) }
                ?.removePrefix(SHORTCUT_PREFIX)
    }
}
