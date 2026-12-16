package com.adso.qash.notifications

import android.app.Notification
import android.os.Build
import android.os.Process
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import java.security.MessageDigest

/**
 * Servicio nativo 100% gratuito y local (on-device) que escucha notificaciones
 * exclusivamente de billeteras y bancos en lista blanca sin enviar datos por red,
 * descartando códigos OTP/verificación, notificaciones continuas y perfiles ajenos.
 */
class QashNotificationListener : NotificationListenerService() {

  companion object {
    private const val MAX_RAW_CAPTURE_LEN = 2000
    private const val MAX_TITLE_LEN = 150
    private const val MAX_TEXT_LEN = 500

    private val CONTROL_AND_BIDI_REGEX = Regex(
      "[\\u0000-\\u001F\\u007F-\\u009F\\u200B-\\u200F\\u202A-\\u202E\\u2060-\\u206F\\uFEFF]",
    )
    private val WHITESPACE_REGEX = Regex("\\s+")
    private val OTP_OR_AUTH_REGEX = Regex(
      "\\b(otp|c[oó]digo\\s+de\\s+verificaci[oó]n|c[oó]digo\\s+temporal|clave\\s+din[aá]mica|token\\s+de\\s+seguridad|contrase[nñ]a|recuperaci[oó]n\\s+de\\s+cuenta|inicio\\s+de\\s+sesi[oó]n)\\b",
      RegexOption.IGNORE_CASE,
    )
    private val MONETARY_HINT_REGEX = Regex(
      "(\\$|COP\\b|\\b(enviaste|recibiste|pagaste|retiraste|pasaste|compra|transferencia|consignaci[oó]n|abono)\\b)",
      RegexOption.IGNORE_CASE,
    )

    private val IGNORED_CATEGORIES: Set<String> = setOf(
      Notification.CATEGORY_PROGRESS,
      Notification.CATEGORY_SERVICE,
      Notification.CATEGORY_STATUS,
      Notification.CATEGORY_PROMO,
    )

    val ALLOWED_PACKAGES: Map<String, String> = mapOf(
      "com.nequi.MobileApp" to "nequi",
      "com.davivienda.daviplataapp" to "daviplata",
      "com.todo1.mobile" to "bancolombia",
      "com.bancolombia.alamano" to "bancolombia",
    )
  }

  override fun onNotificationPosted(sbn: StatusBarNotification?) {
    if (sbn == null || !QashNotificationEventBus.isCaptureEnabled()) return

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
      if (sbn.user != Process.myUserHandle()) return
    }

    val pkg = sbn.packageName ?: return
    val sourceApp = ALLOWED_PACKAGES[pkg] ?: return

    val notification = sbn.notification ?: return
    if ((notification.flags and Notification.FLAG_ONGOING_EVENT) != 0) return
    if ((notification.flags and Notification.FLAG_GROUP_SUMMARY) != 0) return
    if ((notification.flags and Notification.FLAG_FOREGROUND_SERVICE) != 0) return
    if (notification.category != null && notification.category in IGNORED_CATEGORIES) return

    val extras = notification.extras ?: return
    val rawTitle = extras.getCharSequence(Notification.EXTRA_TITLE)?.take(MAX_RAW_CAPTURE_LEN)?.toString() ?: ""
    val rawBigText = extras.getCharSequence(Notification.EXTRA_BIG_TEXT)?.take(MAX_RAW_CAPTURE_LEN)?.toString()
    val rawShortText = extras.getCharSequence(Notification.EXTRA_TEXT)?.take(MAX_RAW_CAPTURE_LEN)?.toString()
    val rawBody = if (!rawBigText.isNullOrBlank()) rawBigText else (rawShortText ?: "")

    val cleanTitle = sanitizeText(rawTitle, MAX_TITLE_LEN)
    val cleanBody = sanitizeText(rawBody, MAX_TEXT_LEN)
    if (cleanTitle.isEmpty() && cleanBody.isEmpty()) return

    val safeText = assembleBoundedText(cleanTitle, cleanBody)
    if (OTP_OR_AUTH_REGEX.containsMatchIn(safeText) && !MONETARY_HINT_REGEX.containsMatchIn(safeText)) {
      return
    }

    val timestamp = if (sbn.postTime > 0L) sbn.postTime else System.currentTimeMillis()
    val identityKey = sbn.key ?: pkg
    val dedupeKey = sha256Hex("$identityKey|$timestamp|$pkg|$safeText")

    QashNotificationEventBus.dispatchOrBuffer(
      BankNotificationPayload(
        sourceApp = sourceApp,
        packageName = pkg,
        title = cleanTitle,
        text = safeText,
        timestamp = timestamp,
        dedupeKey = dedupeKey,
      ),
    )
  }

  private fun assembleBoundedText(title: String, body: String): String {
    if (body.isEmpty()) return title.take(MAX_TEXT_LEN)
    if (title.isEmpty()) return body.take(MAX_TEXT_LEN)
    val combined = "$title: $body"
    if (combined.length <= MAX_TEXT_LEN) return combined
    // Priorizar siempre el cuerpo (monto y comercio) sobre un título largo.
    val prefixBudget = (MAX_TEXT_LEN - body.length - 2).coerceAtLeast(0)
    return if (prefixBudget >= 12) {
      "${title.take(prefixBudget)}: $body"
    } else {
      body.take(MAX_TEXT_LEN)
    }
  }

  private fun sanitizeText(input: String, maxLen: Int): String {
    val bounded = if (input.length > MAX_RAW_CAPTURE_LEN) {
      input.substring(0, MAX_RAW_CAPTURE_LEN)
    } else {
      input
    }
    val normalized = bounded
      .replace(CONTROL_AND_BIDI_REGEX, " ")
      .replace(WHITESPACE_REGEX, " ")
      .trim()
    return if (normalized.length > maxLen) normalized.substring(0, maxLen) else normalized
  }

  private fun sha256Hex(raw: String): String {
    val digest = MessageDigest.getInstance("SHA-256").digest(raw.toByteArray(Charsets.UTF_8))
    return digest.joinToString("") { "%02x".format(it) }
  }
}
