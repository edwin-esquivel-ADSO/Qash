# 💡 Cómo Está Pensada Qash — Diseño, Flujo Contable y Visión

Este documento explica las decisiones de producto, modelo financiero y arquitectura que dieron forma a **Qash**.

---

## 1. Propósito y Filosofía del Producto

**Qash** nace para resolver tres problemas diarios en finanzas personales:
1. Olvidar pequeños gastos cotidianos por la pereza de abrir una hoja de cálculo o formulario largo.
2. Creer que todo el dinero en la cuenta está disponible para gastar, ignorando lo que ya debería haberse ahorrado o lo que corresponde a préstamos.
3. Evitar aplicaciones que cobran suscripciones, muestran publicidad o exigen vincular credenciales bancarias en servidores de terceros.

Por eso Qash se diseñó bajo cuatro pilares:
- **Offline-First y Local-First:** funciona sin internet; los datos financieros viven dentro del teléfono del usuario.
- **Privacidad Real:** cero telemetría, cero analíticas, cero anuncios y aislamiento estricto por usuario (`usuario_id`) si dos personas usan la app en el mismo dispositivo.
- **Registro en < 5 segundos:** modal rápido (`+`) y captura gratuita de alertas bancarias en Android con confirmación en **1 toque**.
- **Claridad contable para principiantes:** separa explícitamente dinero disponible real, reserva de ahorro, metas y cartera de préstamos.

---

## 2. Cómo Funciona el Modelo Contable Real

A diferencia de calculadoras simples de «Ingresos − Gastos», Qash modela el dinero real en cuatro bloques:

```text
Ingresos Totales ──► Split automático (% o $ fijo) ──► Fondo de Ahorro (Metas + Reserva Libre)
                 └──► Ingreso Neto Disponible
                         │
                         ├─ (-) Gastos diarios
                         ├─ (-) Préstamos «Por cobrar» pendientes (dinero prestado fuera de tu bolsillo)
                         ├─ (+) Abonos recibidos sobre «Por cobrar»
                         ├─ (+) Préstamos «Por pagar» pendientes (efectivo temporal recibido)
                         ├─ (-) Pagos hechos sobre «Por pagar»
                         └─ (-) Aportes a metas tomados desde «Disponible»
                         =  SALDO DISPONIBLE REAL
```

**Reglas clave:**
- Si prestas `$100.000`, tu **Saldo Disponible Real** baja inmediatamente en `$100.000` hasta que el deudor abone o salde la deuda (evita gastar dinero que no tienes en mano).
- Al abonar sobre un préstamo con interés, la recuperación de capital e intereses se refleja en tu saldo disponible real conforme ingresa cada abono.
- Al crear o aportar a una meta de ahorro, el modo **Automático** consume primero tu **Reserva de ahorro libre** antes de tocar tu **Saldo Disponible Real**; si eliges **Solo Reserva libre**, nunca descuenta de tu disponible diario.

---

## 3. Cómo Está Pensado el Sistema de Captura Bancaria Gratuita

Para automatizar movimientos sin pagar APIs Open Banking ni servidores intermediarios:
1. En Android, el servicio nativo `QashNotificationListener.kt` escucha notificaciones **exclusivamente** de paquetes en lista blanca (`com.nequi.MobileApp`, `com.davivienda.daviplataapp`, `com.todo1.mobile`, `com.bancolombia.alamano`).
2. Antes de salir de la capa nativa, descarta notificaciones continuas, promociones y códigos OTP/seguridad; además valida caracteres de control/BiDi (`notificationBridge.ts`).
3. `bankRegexParser.ts` clasifica localmente ingresos vs gastos y extrae el monto sin enviar texto a internet.
4. `NotificationUiSessionCoordinator` solo permite la captura cuando hay **una sesión activa desbloqueada** con alertas habilitadas, y purga cualquier búfer pendiente al bloquear o cerrar sesión para impedir mezcla entre cuentas.
5. Ninguna alerta entra directamente a la contabilidad: pasa a la **bandeja pendiente** hasta que el usuario pulsa **Confirmar con 1 toque**.

---

## 4. Seguridad por Capas

| Capa | Mecanismo Implementado |
| :--- | :--- |
| **Autenticación local** | Login aislado (sin listar cuentas), PIN 4–6 dígitos o contraseña segura `>= 8` caracteres con barra de fortaleza. |
| **Criptografía** | Hashes `PBKDF2-HMAC-SHA256` + sal aleatoria de 16 bytes guardados en Keystore/Keychain (`expo-secure-store`). |
| **Fuerza bruta** | Lockout exponencial (`30s -> 60s -> 120s -> 300s`) tras 5 fallos, más comparación con trabajo dummy ante correos inexistentes. |
| **Recuperación** | Llave única de recuperación rotativa tras un solo uso; utilitario temporal OTP de 5 min y 1 solo uso con bloqueo a 5 fallos. |
| **Dispositivo Android** | `FLAG_SECURE`, `allowBackup=false`, `usesCleartextTraffic=false`, `R8` activo y 9 permisos innecesarios bloqueados. |
| **Biometría** | Validación fuerte (`BIOMETRIC_STRONG`), con auto-disparo seguro al abrir bloqueo sin fallos previos y sin permitir omisión ante cancelación. |

---

## 5. Escalabilidad y Evolución Futura

- **Actual (Local APK / Web):** arquitectura modular en capas (`src/modules` UI <-> `QashProvider` + `sqliteUiBridge` <-> `QashStoreFacade` <-> `expo-sqlite` + Kotlin nativo).
- **Optimización incremental:** a medida que crezca el volumen de transacciones por usuario, el puente permite migrar de sincronización por snapshot hacia operaciones directas paginadas sobre `QashStoreFacade.transactions` sin cambiar las pantallas.
- **Si se agrega nube opcional en el futuro:** los datos locales siguen siendo la fuente primaria; cualquier sincronización o eventual rol administrativo Web deberá vivir detrás de un backend propio con RBAC validado en servidor y sesiones con cookies `HttpOnly; Secure; SameSite=Strict`.
