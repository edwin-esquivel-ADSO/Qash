# 🚀 Checklist Senior de Publicación en Google Play Store — Qash (`com.adso.qash`)

Esta guía asegura que **Qash** se publique en Google Play Console sin rechazos ni errores de seguridad o política.

---

## 1. Estrategia de Perfiles en `eas.json`

| Perfil | Comando | Artefacto | `NotificationListenerService` | Uso recomendado |
| :--- | :--- | :--- | :--- | :--- |
| **`preview`** *(Opción B)* | `npx eas-cli build -p android --profile preview` | `.apk` | **NO** (`false`) | Compartir a cualquier celular Android sin bloqueo antifraude de Google Play Protect. |
| **`production`** *(Opción C)* | `npx eas-cli build -p android --profile production` | `.aab` | **NO** (`false`) | Subida oficial v1 a Google Play Console (Internal -> Closed -> Production) con mínima fricción de revisión. |
| `preview-listener` | `npx eas-cli build -p android --profile preview-listener` | `.apk` | **SÍ** (`true`) | Solo pruebas técnicas instalando por cable USB (`adb install`). |
| `production-listener` | `npx eas-cli build -p android --profile production-listener` | `.aab` | **SÍ** (`true`) | Fase 2 futura en Play Store si decides activar lectura automática de bancos con declaración reforzada. |

> **Por qué todas las ediciones mantienen la misma seguridad:** `allowBackup="false"`, `fullBackupContent="false"`, `usesCleartextTraffic="false"`, `dataExtractionRules` locales, `FLAG_SECURE`, `R8` (`minifyEnabled true` + `shrinkResources true`), `PBKDF2-HMAC-SHA256` en Android Keystore, biometría fuerte (`BIOMETRIC_STRONG`), lockout exponencial y 9 permisos invasivos bloqueados.

---

## 2. Paso a Paso Exacto para Publicar en Google Play Console (Opción C)

### Paso 1 — Crear cuenta y verificación de identidad en Play Console
1. Regístrate en [Google Play Console](https://play.google.com/console) (**pago único de \$25 USD**).
2. Completa verificación de identidad (documento + dirección/teléfono).
3. **Importante (cuentas personales nuevas):** antes de abrir *Producción*, Google exige una **Prueba cerrada (*Closed Testing*) con mínimo 12 testers registrados durante 14 días consecutivos**.

### Paso 2 — Publicar la URL de Política de Privacidad
Google Play exige una **URL HTTPS pública** (no un archivo local ni Google Drive privado):
- Opción gratuita más rápida: activar **GitHub Pages** o subir `docs/PRIVACY_POLICY.md` a una página pública de Vercel/Netlify (ej. `https://edwin-esquivel-adso.github.io/Qash/privacy-policy`).
- Verifica que la URL abra sin pedir login en modo incógnito.

### Paso 3 — Generar el App Bundle (`.aab`) firmado para Play Store
Ejecuta desde `C:\Users\esqui\OneDrive\Desktop\Qash`:
```powershell
npx eas-cli build -p android --profile production
```
- **Primera subida:** descarga el `.aab` generado en Expo y súbelo en **Play Console -> Crear app -> Pruebas internas / cerradas -> Crear versión**.
- **Play App Signing:** acepta que Google gestione la clave de firma de distribución (*Upload Key* = Keystore de EAS). Nunca pierdas acceso al proyecto `@alejostack/qash` en Expo.
- **Actualizaciones futuras:** `production` tiene `"autoIncrement": true` para `versionCode`, o sube manualmente `version` (`1.0.1 -> 1.0.2`) en `app.json`.

### Paso 4 — Recursos gráficos obligatorios para la ficha
- **Ícono de alta resolución:** `512 × 512 px` (PNG sin transparencia).
- **Gráfico de funciones (*Feature graphic*):** `1024 × 500 px` (PNG/JPG).
- **Capturas de teléfono:** mínimo 2 (ideal 4–6, relación `16:9` o `9:16`, ej. Dashboard Claro/Oscuro, Registro Rápido, Préstamos y Metas). *(Recuerda: como `FLAG_SECURE` bloquea capturas dentro del APK release, tómalas desde el preview Web en tamaño móvil `390×844` o un emulador con vista previa).*
- **Título (<=30 chars):** `Qash: Gastos y Ahorro Local`
- **Descripción corta (<=80 chars):** `Controla ingresos, gastos, ahorros y préstamos 100% privado en tu teléfono.`

### Paso 5 — Respuestas exactas de formularios de Play Console (v1 sin listener)

| Formulario Play Console | Qué responder en Qash v1 (`production`) |
| :--- | :--- |
| **Acceso a la app (*App access*)** | «No requiere cuenta en servidor / todas las funciones disponibles». Incluye nota al revisor: *«El usuario puede crear una cuenta local al instante o pulsar **Probar modo demo (datos de ejemplo)** en la pantalla inicial para evaluar la app sin registro.»* |
| **Anuncios (*Ads*)** | **No**, la app no contiene anuncios. |
| **Seguridad de datos (*Data Safety*)** | ¿Recopila o comparte datos de usuario fuera del dispositivo? **No.** Qash opera 100% offline/on-device en SQLite y Keystore; no envía datos a servidores ni SDKs de terceros. |
| **Eliminación de cuentas** | Las cuentas son exclusivamente locales en el dispositivo (no existen en servidor); además la app incluye **Perfil -> Eliminar cuenta** para borrado irreversible local. |
| **Clasificación de contenido (IARC)** | Finanzas personales / productividad. Sin violencia, apuestas, UGC ni compras dentro de la app -> calificación **Todos / PEGI 3**. |
| **Público objetivo** | `18+` (o `13+`, evita `niños < 13` para no activar política *Designed for Families*). |
| **Apps financieras** | Declarar que es **herramienta de presupuesto/registro personal** (no ofrece préstamos reales, no mueve dinero real, no es banco ni billetera). |
| **Aplicaciones de noticias / COVID / gobierno** | **No.** |

### Paso 6 — Flujo de lanzamiento seguro
1. **Pruebas internas** (tú + Covaleda): instalar desde enlace privado de Play Store y verificar huella lateral Samsung A15 5G, bloqueo PIN, creación de cuenta, movimientos, préstamos, metas, PDF/JSON/CSV y eliminación de cuenta.
2. **Prueba cerrada** (12+ testers reales por 14 días seguidos con Gmail).
3. Solicitar acceso a **Producción** y publicar rollout gradual (ej. `20% -> 50% -> 100%`).

---

## 3. Si más adelante activas `production-listener` (Fase 2 con bancos automáticos)
Antes de subir una versión con `QASH_ENABLE_NOTIFICATION_LISTENER=true` a Play Store:
1. Mostrar **divulgación destacada dentro de la app (*Prominent Disclosure*)** antes de abrir Ajustes de *Acceso a notificaciones*, explicando qué datos locales lee (Nequi/Daviplata/Bancolombia) y que nunca se transmiten fuera del dispositivo.
2. Grabar video corto de demostración del flujo para la revisión de Play Console.
3. Actualizar **Data Safety** y **Política de Privacidad** indicando explícitamente el uso de `NotificationListenerService`.
