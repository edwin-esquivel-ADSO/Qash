package com.adso.qash.notifications

import android.os.SystemClock
import java.util.ArrayDeque
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

data class BankNotificationPayload(
  val sourceApp: String,
  val packageName: String,
  val title: String,
  val text: String,
  val timestamp: Long,
  val dedupeKey: String,
  val capturedAtElapsedMs: Long = SystemClock.elapsedRealtime(),
)

/**
 * Bus en memoria (100% on-device, sin escritura a disco ni red) que sincroniza
 * en orden FIFO la entrega al puente React Native, evita condiciones de carrera
 * entre emisión y drenado, y aplica TTL de expiración y deduplicación monotónica.
 */
object QashNotificationEventBus {
  private const val MAX_BUFFER_SIZE = 50
  private const val MAX_DEDUPE_CACHE = 150
  private const val DEDUPE_WINDOW_MS = 10_000L
  private const val BUFFER_TTL_MS = 24L * 60L * 60L * 1000L

  private val bufferLock = Any()
  private val deliveryLock = Any()
  private val pendingBuffer = ArrayDeque<BankNotificationPayload>()
  private val recentKeys = LinkedHashMap<String, Long>(MAX_DEDUPE_CACHE)
  private val captureEnabled = AtomicBoolean(true)

  private val deliveryExecutor = Executors.newSingleThreadExecutor { runnable ->
    Thread(runnable, "QashNotifDelivery").apply { isDaemon = true }
  }

  @Volatile
  private var dispatcher: ((BankNotificationPayload) -> Boolean)? = null

  fun setCaptureEnabled(enabled: Boolean) {
    captureEnabled.set(enabled)
    if (!enabled) {
      clearBuffer()
    }
  }

  fun isCaptureEnabled(): Boolean = captureEnabled.get()

  fun setDispatcher(handler: ((BankNotificationPayload) -> Boolean)?) {
    synchronized(bufferLock) {
      dispatcher = handler
    }
    if (handler != null) {
      scheduleFlush()
    }
  }

  fun clearDispatcherIfMatches(handler: (BankNotificationPayload) -> Boolean) {
    synchronized(bufferLock) {
      if (dispatcher === handler) {
        dispatcher = null
      }
    }
  }

  fun clearBuffer() {
    synchronized(bufferLock) {
      pendingBuffer.clear()
      recentKeys.clear()
    }
  }

  fun dispatchOrBuffer(payload: BankNotificationPayload) {
    if (!captureEnabled.get()) {
      return
    }

    val monoNow = SystemClock.elapsedRealtime()
    val normalizedPayload = payload.copy(capturedAtElapsedMs = monoNow)

    val shouldFlush: Boolean
    synchronized(bufferLock) {
      if (!captureEnabled.get()) {
        return
      }
      pruneExpiredStateLocked(monoNow)
      val lastSeen = recentKeys[normalizedPayload.dedupeKey]
      if (lastSeen != null && (monoNow - lastSeen) <= DEDUPE_WINDOW_MS) {
        return
      }
      rememberKeyLocked(normalizedPayload.dedupeKey, monoNow)
      if (pendingBuffer.size >= MAX_BUFFER_SIZE) {
        pendingBuffer.removeFirst()
      }
      pendingBuffer.addLast(normalizedPayload)
      shouldFlush = dispatcher != null
    }

    if (shouldFlush) {
      scheduleFlush()
    }
  }

  fun drainBuffer(): List<BankNotificationPayload> {
    if (!captureEnabled.get()) {
      clearBuffer()
      return emptyList()
    }
    val monoNow = SystemClock.elapsedRealtime()
    synchronized(deliveryLock) {
      synchronized(bufferLock) {
        pruneExpiredStateLocked(monoNow)
        if (pendingBuffer.isEmpty()) {
          return emptyList()
        }
        val drained = pendingBuffer.toList()
        pendingBuffer.clear()
        return drained
      }
    }
  }

  fun scheduleFlush() {
    deliveryExecutor.execute {
      flushPendingLocked()
    }
  }

  private fun flushPendingLocked() {
    synchronized(deliveryLock) {
      while (true) {
        val nextItem: BankNotificationPayload
        val activeHandler: ((BankNotificationPayload) -> Boolean)?
        synchronized(bufferLock) {
          pruneExpiredStateLocked(SystemClock.elapsedRealtime())
          activeHandler = dispatcher
          if (activeHandler == null || pendingBuffer.isEmpty() || !captureEnabled.get()) {
            return
          }
          nextItem = pendingBuffer.removeFirst()
        }

        val delivered = try {
          activeHandler.invoke(nextItem)
        } catch (_: Exception) {
          false
        }

        if (!delivered) {
          synchronized(bufferLock) {
            if (captureEnabled.get()) {
              if (pendingBuffer.size >= MAX_BUFFER_SIZE) {
                pendingBuffer.removeLast()
              }
              pendingBuffer.addFirst(nextItem)
            }
          }
          return
        }
      }
    }
  }

  private fun pruneExpiredStateLocked(monoNow: Long) {
    val keyIterator = recentKeys.entries.iterator()
    while (keyIterator.hasNext()) {
      val entry = keyIterator.next()
      if (monoNow - entry.value > DEDUPE_WINDOW_MS) {
        keyIterator.remove()
      }
    }
    while (pendingBuffer.isNotEmpty()) {
      val head = pendingBuffer.peekFirst() ?: break
      if (monoNow - head.capturedAtElapsedMs > BUFFER_TTL_MS) {
        pendingBuffer.removeFirst()
      } else {
        break
      }
    }
  }

  private fun rememberKeyLocked(key: String, monoNow: Long) {
    if (recentKeys.size >= MAX_DEDUPE_CACHE) {
      val firstKey = recentKeys.keys.firstOrNull()
      if (firstKey != null) {
        recentKeys.remove(firstKey)
      }
    }
    recentKeys[key] = monoNow
  }
}
