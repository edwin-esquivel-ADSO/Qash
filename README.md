# 💸 Qash — Control Inteligente de Finanzas Personales

**Qash** es una aplicación financiera personal **100% local-first (offline-first)** pensada para registrar gastos e ingresos en segundos, separar ahorros reales, administrar préstamos con interés y capturar alertas bancarias en Android (Nequi, Daviplata y Bancolombia) de forma gratuita, privada y aislada por usuario sin depender de servidores ni suscripciones.

---

## 🏗 Arquitectura del Proyecto

Qash utiliza una arquitectura modular por capas con separación estricta entre **Interfaz (Módulo B)**, **Dominio / Datos (Módulo A)** y **Puente Nativo Android**:

```text
┌────────────────────────────────────────────────────────────────────┐
│  PRESENTACIÓN (React Native 0.88 + Expo SDK 58 + TypeScript)       │
│  src/modules/{auth,dashboard,expenses,loans,savings}               │
│  src/navigation/ · src/components/ · src/styles/ (Claro / Oscuro)  │
└───────────────────────────────┬────────────────────────────────────┘
                                │ Estado & Puente Multiplataforma
┌───────────────────────────────▼────────────────────────────────────┐
│  CONTEXTO Y PUENTE DE SINCRONIZACIÓN                               │
│  src/context/QashProvider.tsx + src/services/qashStore/            │
│  (nativeStoreLoader.ts Android/iOS  |  nativeStoreLoader.web.ts)   │
└───────────────────────────────┬────────────────────────────────────┘
                                │ Contratos src/types/
┌───────────────────────────────▼────────────────────────────────────┐
│  DOMINIO, SEGURIDAD Y PERSISTENCIA                                 │
│  SQLite (expo-sqlite) · Keystore (expo-secure-store, PBKDF2-SHA256)│
│  src/database/ · src/services/{accounts,accounting,transactions,   │
│                                categories,export,notifications}    │
└───────────────────────────────┬────────────────────────────────────┘
                                │ NativeEventEmitter / Regex Local
┌───────────────────────────────▼────────────────────────────────────┐
│  CAPA NATIVA ANDROID (Kotlin + Expo Config Plugin)                 │
│  QashNotificationListener.kt · FLAG_SECURE · R8 · allowBackup=false│
└────────────────────────────────────────────────────────────────────┘
```

| Capa | Tecnologías Principales |
| :--- | :--- |
| **Frontend / Móvil & Web** | React Native `0.88`, Expo SDK `58`, React `19`, TypeScript `7`, `react-native-svg` |
| **Base de Datos Local** | `expo-sqlite` (esquema relacional V3 en Android/iOS) + respaldo aislado en Web |
| **Seguridad & Biometría** | `expo-secure-store` (Keystore/Keychain), `expo-crypto` (PBKDF2), `expo-local-authentication` |
| **Nativo Android** | `NotificationListenerService` en Kotlin + Config Plugin con `FLAG_SECURE` y R8 |
| **Pruebas & Compilación** | Jest 30 + Testing Library + `node:sqlite` + EAS Build (`eas.json`) |

---

## 🗄 Base de Datos (`src/database/schema.ts` — Versión 3)

La persistencia nativa corre sobre **SQLite local** con integridad referencial activa (`PRAGMA foreign_keys = ON`, modo `WAL`), aislamiento estricto por `usuario_id` y borrado en cascada (`ON DELETE CASCADE`). Las credenciales (`pin_hash`, llave de recuperación e intentos fallidos) nunca se guardan en texto plano ni en tablas abiertas: viven cifradas con sal `PBKDF2-HMAC-SHA256` en Keystore (`expo-secure-store`).

```mermaid
erDiagram
    USUARIOS ||--o{ TRANSACCIONES : registra
    USUARIOS ||--o{ PRESTAMOS : administra
    USUARIOS ||--o{ METAS_AHORRO : define
    USUARIOS ||--o{ NOTIFICACIONES_PENDIENTES : encola
    USUARIOS ||--o{ CATEGORIAS : personaliza
    CATEGORIAS ||--o{ TRANSACCIONES : clasifica
    PRESTAMOS ||--o{ ABONOS : recibe

    USUARIOS {
        text id PK
        text nombre
        text email
        text moneda "COP | USD | EUR"
        text tema "claro | oscuro"
        int porcentaje_ahorro_default
        text modo_ahorro_default "porcentaje | fijo"
        int monto_ahorro_default
        int pin_habilitado
        int biometria_habilitada
        int notificaciones_habilitadas
    }

    CATEGORIAS {
        text id PK
        text usuario_id FK "NULL si default"
        text nombre
        text tipo "ingreso | gasto"
        text icono
        text color
        int es_default
    }

    TRANSACCIONES {
        text id PK
        text usuario_id FK
        text categoria_id FK
        int monto
        text tipo "ingreso | gasto"
        text descripcion
        text ubicacion
        text fecha_registro
        text origen "manual | notificacion"
        int ahorro_asignado
    }

    PRESTAMOS {
        text id PK
        text usuario_id FK
        text tipo "por_cobrar | por_pagar"
        text contacto_nombre
        int monto_inicial
        text modo_interes "ninguno | porcentaje | fijo"
        int total_a_pagar
        int saldo_pendiente
        text estado "pendiente | abonado | saldado"
    }

    ABONOS {
        text id PK
        text prestamo_id FK
        int monto_abonado
        text fecha_abono
        text nota
    }

    METAS_AHORRO {
        text id PK
        text usuario_id FK
        text titulo
        int monto_objetivo
        int monto_actual
        int monto_desde_disponible
        text fecha_limite
    }

    NOTIFICACIONES_PENDIENTES {
        text id PK
        text usuario_id FK
        text app_origen "nequi | daviplata | bancolombia"
        text tipo "ingreso | gasto"
        int monto
        text texto_original
        text dedupe_key
    }
```

> Tablas auxiliares de integridad en V3: `schema_migrations`, `categorias_ocultas_usuario` y `notificaciones_pendientes_legacy_cuarentena`.

---

## 📚 Manuales y Documentación Técnica (`docs/`)

Toda la documentación extensa y guías detalladas viven dentro de la carpeta [`docs/`](./docs):

- 📘 **[Manual de Usuario](./docs/MANUAL_USUARIO.md)** — Uso paso a paso de cuentas aisladas, Dashboard, registro `<5s`, préstamos, metas, biometría y exportación PDF/JSON/CSV.
- 🛠 **[Manual de Desarrollador](./docs/MANUAL_DESARROLLADOR.md)** — Requisitos, comandos, estructura completa de carpetas, seguridad, cumplimiento Play Store y compilación de APK/AAB con `eas.json`.
- 💡 **[Cómo Está Pensada la Aplicación](./docs/DISENO_APLICACION.md)** — Filosofía offline-first, modelo contable real, flujo gratuito de alertas bancarias y escalabilidad.
- 🧱 **[Arquitectura Modular y Reglas de Equipo](./docs/arquitectura.md)** — División de módulos A/B y contratos TypeScript.
- 🔒 **[Política de Privacidad Local](./docs/PRIVACY_POLICY.md)** — Manejo on-device de datos, permisos y eliminación total.
- 🏦 **[Patrones Regex Bancarios](./docs/regex_bancos.md)** — Reglas locales para Nequi, Daviplata y Bancolombia.

---

## 👥 Creadores

- **Edwin Esquivel** — [@edwin-esquivel-ADSO](https://github.com/edwin-esquivel-ADSO)
- **Jose Esneider Covaleda Hortúa** — [@covaleda402](https://github.com/covaleda402)

*Tecnología en Análisis y Desarrollo de Software (ADSO) — SENA*
