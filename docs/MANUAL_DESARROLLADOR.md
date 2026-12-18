# 🛠 Manual de Desarrollador — Qash

Guía técnica para configurar el entorno, entender la arquitectura del código, ejecutar pruebas y compilar entregables Web y Android (`.apk` / `.aab`).

---

## 1. Requisitos del Entorno

- **Node.js:** v20 o v22 LTS (la suite SQLite en pruebas utiliza `node:sqlite` integrado en Node 22+).
- **npm:** v10+.
- **React Native / Expo:** Expo SDK `~58.1` + React Native `0.88.1` + React `19.3.0` + TypeScript `~7.0.2`.
- **Opcional para compilación móvil:**
  - En la nube (recomendado sin instalar Android Studio): cuenta Expo y `npx eas-cli`.
  - Local en PC/macOS/Linux: Android Studio / Android SDK + JDK 17/21+ + Gradle.

---

## 2. Instalación y Comandos Principales

```bash
# 1. Instalar dependencias exactas
npm ci

# 2. Verificar tipado estricto TypeScript
npm run typecheck

# 3. Ejecutar la suite completa de pruebas (12 suites Jest)
npm test -- --no-cache

# 4. Levantar servidor Expo de desarrollo
npm start

# 5. Exportar versión estática Web (sin bundling WASM de sqlite)
npx expo export --platform web

# 6. Generar proyecto nativo Android desde app.json + Config Plugin
npx expo prebuild --platform android --clean
```

---

## 3. Estructura del Código Fuente

```text
Qash/
├── app.json                                # Configuración Expo, permisos Android bloqueados y Privacy Manifests iOS
├── eas.json                                # Perfiles EAS Build: development, preview (APK) y production (AAB)
├── docs/                                   # Manuales, arquitectura, política de privacidad y regex bancarios
├── src/
│   ├── __tests__/                          # 12 suites Jest (SQLite V1-V3, contabilidad, UI, seguridad, B8 bridge)
│   ├── assets/logos/                       # Iconos, splash y logos oficiales de Qash
│   ├── components/                         # UI reutilizable (QashCard, PrimaryButton, PasswordStrengthMeter, etc.)
│   ├── context/QashProvider.tsx            # Estado reactivo multiusuario, aislamiento RAM y sincronía SQLite/listener
│   ├── database/
│   │   ├── client.ts                       # Apertura adaptada a expo-sqlite
│   │   ├── migrations.ts & schema.ts       # Esquema relacional V1 -> V3 con PRAGMA foreign_keys = ON
│   │   └── multiUserHelpers.ts & seed.ts   # Validación estricta de usuario_id y categorías iniciales
│   ├── modules/
│   │   ├── auth/                           # AccountSwitcherView, PinLockOverlay, ProfileScreen
│   │   ├── dashboard/                      # DashboardScreen y CategoryDonutChart SVG
│   │   ├── expenses/                       # QuickTransactionModal y HistoryScreen
│   │   ├── loans/                          # LoansScreen (cartera por cobrar/pagar e intereses)
│   │   ├── savings/                        # SavingsScreen (regla de ahorro y metas)
│   │   └── shared/                         # qashAccounting.ts y seedData.ts
│   ├── navigation/AppNavigator.tsx         # Navegación responsive (dock móvil simétrico / barra lateral Web) + AppState lock
│   ├── services/
│   │   ├── accounting/                     # Motor contable SQLite
│   │   ├── accounts/                       # Gestión segura de cuentas en SQLite (PBKDF2 + rehash)
│   │   ├── categories/                     # Categorías por usuario y defaults globales
│   │   ├── export/                         # Exportación JSON / CSV en disco nativo
│   │   ├── notifications/
│   │   │   ├── native/*.kt                 # QashNotificationListener, EventBus, Module, Package (Kotlin)
│   │   │   ├── withQashNotificationListener.js # Expo Config Plugin (Manifest, FLAG_SECURE, R8, ProGuard, backup rules)
│   │   │   ├── notificationBridge.ts       # Bridge RN con lista blanca de paquetes y sanitización BiDi
│   │   │   ├── bankRegexParser.ts          # Parser regex local Nequi / Daviplata / Bancolombia
│   │   │   └── pendingNotificationQueue.ts # Cola SQLite anti-duplicados por usuario
│   │   ├── qashStore/
│   │   │   ├── qashStoreFacade.ts          # Fachada unificada multiusuario con mutex transaccional
│   │   │   ├── notificationSessionController.ts # Control de captura fail-closed por sesión
│   │   │   ├── sqliteUiBridge.ts           # Adaptador React <-> SQLite + NotificationUiSessionCoordinator
│   │   │   └── nativeStoreLoader(.web).ts  # Carga condicional por plataforma (evita wa-sqlite.wasm en Web)
│   │   └── transactions/                   # CRUD de movimientos SQLite
│   ├── styles/                             # Paletas claro/oscuro, tipografía y espaciado
│   ├── types/                              # Contratos TypeScript (models.ts, services.ts)
│   └── utils/
│       ├── pinSecurity.ts                  # PBKDF2-HMAC-SHA256, lockout exponencial, SecureStore, códigos temporales
│       ├── formatters.ts                   # Moneda COP/USD/EUR, fechas DD/MM/AAAA, correos confiables
│       ├── avatarHelper.ts                 # Validación de peso y limpieza de metadatos EXIF/tEXt/XMP
│       └── pdfExport.ts                    # Generador local PDF-1.4 sin dependencias externas
└── App.tsx
```

---

## 4. Separación Multiplataforma (Web vs Android Nativo)

Para compilar tanto **Web** como **Android/iOS** desde el mismo código:
- Metro resuelve automáticamente `src/services/qashStore/nativeStoreLoader.web.ts` en navegador (retorna `null` sin importar `expo-sqlite` ni su binario `wa-sqlite.wasm`), y `nativeStoreLoader.ts` en móvil nativo (`openQashStoreFacade()`).
- En Android nativo, `sqliteUiBridge.ts` coordina:
  - `syncUserSnapshotToSqliteStore()` dentro de `store.db.withTransactionAsync` reemplazando exclusivamente registros del `usuario_id` desbloqueado.
  - `NotificationUiSessionCoordinator` habilitando el bridge Kotlin únicamente mientras la cuenta está desbloqueada y `notificaciones_habilitadas === true`, purgando búfer nativo y caché al bloquear o cambiar de cuenta.

---

## 5. Seguridad y Cumplimiento Nativo (`withQashNotificationListener.js`)

1. **Hashing y Secretos (`src/utils/pinSecurity.ts`):**
   - `PBKDF2-HMAC-SHA256` (`10.000` iteraciones, RFC 2898) con sal de 16 bytes generada vía `expo-crypto`.
   - En móvil usa `expo-secure-store` (Android Keystore / iOS Keychain) de modo **fail-closed** si el almacén seguro no está disponible.
   - Bloqueo exponencial tras 5 intentos fallidos (`[30s, 60s, 120s, 300s]`).
   - Códigos temporales de verificación (`createExpiringVerificationChallenge`) con TTL de 5 minutos, máximo 5 intentos y marcado inmediato `used = true` al consumirse.
2. **Hardening Android en Prebuild (`withQashNotificationListener.js` + `app.json`):**
   - `android:allowBackup="false"`, `android:fullBackupContent="false"`, `android:usesCleartextTraffic="false"` y `qash_data_extraction_rules.xml`.
   - `WindowManager.LayoutParams.FLAG_SECURE` inyectado en `MainActivity`.
   - **R8 habilitado en Release:** `android.enableMinifyInReleaseBuilds=true`, `android.enableShrinkResourcesInReleaseBuilds=true`, `minifyEnabled true`, `shrinkResources true` y regla `-keep class com.adso.qash.notifications.** { *; }` en `proguard-rules.pro`.
   - Permisos bloqueados explícitamente (`CAMERA`, `RECORD_AUDIO`, `ACCESS_FINE_LOCATION`, `ACCESS_COARSE_LOCATION`, `READ_CONTACTS`, `READ_PHONE_STATE`, `READ_EXTERNAL_STORAGE`, `WRITE_EXTERNAL_STORAGE`, `SYSTEM_ALERT_WINDOW`).

---

## 6. Compilación de APK / AAB y Ciclo de Actualizaciones

Configuración declarada en [`eas.json`](../eas.json):

```bash
# APK interno firmado listo para instalar y probar en móviles Android
npx eas-cli build -p android --profile preview

# App Bundle (.aab) para publicar en Google Play Console (autoIncrement versionCode)
npx eas-cli build -p android --profile production
```

**Importante sobre actualizaciones:** cada cambio en código requiere compilar una **nueva APK/AAB** incrementando `versionCode` en `app.json` (o automáticamente con `production`) y firmando con **exactamente la misma Keystore** para actualizar en el dispositivo conservando intactos SQLite y Keystore.

---

## 7. Pruebas Automatizadas

Las 12 suites en `src/__tests__/` cubren:
- Esquema SQLite V1–V3 y migración de cuarentena multiusuario.
- CRUD transaccional, motor contable, préstamos e intereses y metas con reserva libre.
- Hashing `PBKDF2`, validación de PIN/contraseñas, códigos temporales expirables y rate-limiting.
- Limpieza EXIF de avatares, exportación JSON/CSV anti-inyección y generación PDF local.
- Parser Regex bancario (`Nequi`, `Daviplata`, `Bancolombia`), sanitización BiDi y `NotificationListenerService` bridge fail-closed.
- Flujos UI funcionales completos (`App.tsx`) e integración puente SQLite/UI (`b8SqliteUiBridge.test.ts`).
