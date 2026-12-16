package com.adso.qash.notifications

import android.app.NotificationManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.app.NotificationManagerCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.WritableMap
import com.facebook.react.modules.core.DeviceEventManagerModule
import java.util.concurrent.atomic.AtomicInteger

class QashNotificationModule(
  private val reactContext: ReactApplicationContext,
) : ReactContextBaseJavaModule(reactContext) {

  companion object {
    const val MODULE_NAME = "QashNotificationListener"
    const val EVENT_BANK_NOTIFICATION = "onBankNotificationReceived"
  }

  private val jsListenerCount = AtomicInteger(0)

  private val busDispatcher: (BankNotificationPayload, Long) -> Boolean = { payload, expectedEpoch ->
    emitToJsIfActive(payload, expectedEpoch)
  }

  init {
    QashNotificationEventBus.setDispatcher(busDispatcher)
  }

  override fun getName(): String = MODULE_NAME

  override fun getConstants(): Map<String, Any> {
    return mapOf(
      "EVENT_NAME" to EVENT_BANK_NOTIFICATION,
      "ALLOWED_PACKAGES" to QashNotificationListener.ALLOWED_PACKAGES,
    )
  }

  override fun invalidate() {
    super.invalidate()
    jsListenerCount.set(0)
    QashNotificationEventBus.setCaptureEnabled(false)
    QashNotificationEventBus.clearDispatcherIfMatches(busDispatcher)
  }

  @ReactMethod
  fun addListener(eventName: String) {
    if (eventName == EVENT_BANK_NOTIFICATION) {
      jsListenerCount.incrementAndGet()
      QashNotificationEventBus.scheduleFlush()
    }
  }

  @ReactMethod
  fun removeListeners(count: Double) {
    val dec = count.toInt().coerceAtLeast(0)
    jsListenerCount.updateAndGet { current -> (current - dec).coerceAtLeast(0) }
  }

  @ReactMethod
  fun isPermissionGranted(promise: Promise) {
    try {
      val context = reactApplicationContext
      val expectedComponent = ComponentName(context, QashNotificationListener::class.java)

      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
        val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
        if (manager != null) {
          promise.resolve(manager.isNotificationListenerAccessGranted(expectedComponent))
          return
        }
      }

      val enabledFlat = Settings.Secure.getString(
        context.contentResolver,
        "enabled_notification_listeners",
      ) ?: ""

      val hasExactComponent = enabledFlat
        .split(":")
        .mapNotNull { entry -> ComponentName.unflattenFromString(entry.trim()) }
        .any { comp ->
          comp.packageName == expectedComponent.packageName &&
            comp.className == expectedComponent.className
        }

      val hasPackageAccess = NotificationManagerCompat
        .getEnabledListenerPackages(context)
        .contains(context.packageName)

      promise.resolve(hasExactComponent && hasPackageAccess)
    } catch (_: Exception) {
      promise.reject("E_PERMISSION_CHECK", "No se pudo verificar el permiso de notificaciones.")
    }
  }

  @ReactMethod
  fun openNotificationAccessSettings(promise: Promise) {
    try {
      val context = reactApplicationContext
      val pm = context.packageManager

      val listenerIntent = Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS).apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      if (listenerIntent.resolveActivity(pm) != null) {
        context.startActivity(listenerIntent)
        promise.resolve(true)
        return
      }

      val appDetailsIntent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
        data = Uri.fromParts("package", context.packageName, null)
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      if (appDetailsIntent.resolveActivity(pm) != null) {
        context.startActivity(appDetailsIntent)
        promise.resolve(true)
        return
      }

      promise.resolve(false)
    } catch (_: Exception) {
      promise.reject("E_OPEN_SETTINGS", "No se pudo abrir la configuración de notificaciones.")
    }
  }

  @ReactMethod
  fun getWhitelistedPackages(promise: Promise) {
    try {
      val map = Arguments.createMap()
      for ((pkg, bank) in QashNotificationListener.ALLOWED_PACKAGES) {
        map.putString(pkg, bank)
      }
      promise.resolve(map)
    } catch (_: Exception) {
      promise.reject("E_WHITELIST", "No se pudo obtener la lista blanca de bancos.")
    }
  }

  @ReactMethod
  fun drainPendingRawNotifications(promise: Promise) {
    try {
      val drained = QashNotificationEventBus.drainBuffer()
      val array = Arguments.createArray()
      for (item in drained) {
        array.pushMap(toWritableMap(item))
      }
      promise.resolve(array)
    } catch (_: Exception) {
      promise.reject("E_DRAIN_BUFFER", "No se pudieron obtener las notificaciones pendientes.")
    }
  }

  @ReactMethod
  fun setCaptureEnabled(enabled: Boolean, promise: Promise) {
    try {
      QashNotificationEventBus.setCaptureEnabled(enabled)
      promise.resolve(enabled)
    } catch (_: Exception) {
      promise.reject("E_SET_CAPTURE", "No se pudo actualizar el estado de captura.")
    }
  }

  @ReactMethod
  fun clearPendingBuffer(promise: Promise) {
    try {
      QashNotificationEventBus.clearBuffer()
      promise.resolve(true)
    } catch (_: Exception) {
      promise.reject("E_CLEAR_BUFFER", "No se pudo limpiar la cola en memoria.")
    }
  }

  private fun emitToJsIfActive(payload: BankNotificationPayload, expectedEpoch: Long): Boolean {
    if (
      jsListenerCount.get() <= 0 ||
      !QashNotificationEventBus.isCaptureEnabled() ||
      QashNotificationEventBus.currentEpoch() != expectedEpoch ||
      !reactApplicationContext.hasActiveReactInstance()
    ) {
      return false
    }
    return try {
      reactApplicationContext
        .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
        .emit(EVENT_BANK_NOTIFICATION, toWritableMap(payload))
      true
    } catch (_: Exception) {
      false
    }
  }

  private fun toWritableMap(payload: BankNotificationPayload): WritableMap {
    return Arguments.createMap().apply {
      putString("sourceApp", payload.sourceApp)
      putString("packageName", payload.packageName)
      putString("title", payload.title)
      putString("text", payload.text)
      putDouble("timestamp", payload.timestamp.toDouble())
      putString("dedupeKey", payload.dedupeKey)
    }
  }
}
