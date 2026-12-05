# 💸 Qash — Control Inteligente de Finanzas y Gastos Personales

> **Gestiona tu dinero, proyecta tus ahorros y monitorea tus gastos en tiempo real.**  
> Proyecto desarrollado por **Jose Esneider Covaleda** y **Edwin Esquivel** — Tecnólogo en Análisis y Desarrollo de Software (ADSO).

---

## 📌 Tabla de Contenido
- [Visión General](#-visión-general)
- [Objetivos del Proyecto](#-objetivos-del-proyecto)
- [Funcionalidades Principales](#-funcionalidades-principales)
- [Propuesta de Vinculación de Notificaciones (100% Gratuita)](#-propuesta-de-vinculación-de-notificaciones-100-gratuita)
- [Alcance del Proyecto](#-alcance-del-proyecto)
- [Stack Tecnológico Implementado](#-stack-tecnológico-implementado)
- [Modelo de Datos Implementado](#-modelo-de-datos-implementado)
- [Estructura del Proyecto](#-estructura-del-proyecto)
- [Estado Actual del Backlog y Módulos](#-estado-actual-del-backlog-y-módulos)
- [Comandos de Desarrollo y Pruebas](#-comandos-de-desarrollo-y-pruebas)
- [Flujo de Trabajo y Buenas Prácticas](#-flujo-de-trabajo-y-buenas-prácticas)
- [Autores](#-autores)

---

## 🌟 Visión General

**Qash** es una solución integral orientada a la gestión financiera personal que elimina la fricción del registro manual de gastos mediante automatización y una experiencia visual interactiva. 

El proyecto nace de una necesidad cotidiana: **saber con exactitud cuánto dinero tenemos, en qué se nos va el día a día y cuánto realmente estamos ahorrando**. Qash combina un control estricto de ingresos y egresos con módulos especializados de **préstamos/deudas** (con cálculo de intereses), **metas de ahorro** y una innovadora propuesta de **captura local de notificaciones bancarias** sin costos de suscripción ni pasarelas de pago de terceros.

---

## 🎯 Objetivos del Proyecto

1. **Visibilidad en Tiempo Real:** Ofrecer un panel de control interactivo que refleje el balance disponible, el monto reservado para ahorro y los gastos consolidados.
2. **Registro sin Fricción:** Permitir el registro de transacciones en menos de 5 segundos con campos opcionales y fecha/hora automatizadas.
3. **Gestión de Préstamos:** Administrar cuentas por cobrar y por pagar, diferenciando dinero real disponible de dinero pendiente de devolución.
4. **Automatización Gratuita:** Aprovechar los servicios nativos de accesibilidad/notificaciones del dispositivo móvil para autocompletar transacciones generadas por billeteras digitales y bancos.
5. **Disciplina de Ahorro:** Facilitar la asignación porcentual o fija de ingresos hacia fondos de ahorro o emergencias antes de incurrir en gastos discrecionales.

---

## 🚀 Funcionalidades Principales

### 1. 📊 Inicio Interactivo y Dashboard Dinámico
- **Tarjetas de Balance:** Visualización inmediata de:
  - Saldo Disponible (efectivo / cuentas bancarias).
  - Fondo de Ahorro acumulado.
  - Total gastado en el periodo actual.
- **Gráficos Dinámicos:** Desglose porcentual de gastos por categoría (Alimentación, Transporte, Servicios, Ocio, etc.).
- **Botón de Acción Rápida (FAB):** Acceso inmediato para añadir gasto, ingreso o préstamo con un solo toque.

### 2. 🧾 Registro Ágil de Gastos e Ingresos
- **Monto y Categoría:** Selección rápida de tipo de movimiento y concepto.
- **Ubicación / Comercio (Opcional):** Registro del lugar donde se realizó la compra (ej. "D1", "Supermercado", "SENA").
- **Timestamp Automático:** Fecha y hora capturadas automáticamente con posibilidad de edición manual.
- **Historial Completo:** Listado cronológico de movimientos con búsqueda y filtros por rango de fecha, categoría o método de pago.

### 3. 🤝 Módulo de Préstamos y Cartera
- **Control Dual:** Registro de dinero que prestas (cuentas por cobrar) y dinero que te prestan (deudas).
- **Detalle de la Operación:** Nombre de la persona involucrada, fecha pactada de devolución y observaciones.
- **Cálculo de Interés (Opcional):** Soporte para interés simple (% mensual o monto fijo acordado).
- **Gestión de Estados:**
  - 🟡 *Pendiente* (sin pagos).
  - 🔵 *Abonado* (registro de pagos parciales con historial).
  - 🟢 *Saldado* (deuda liquidada en su totalidad).
- **Regla Contable:** Los cobros pendientes no inflan falsamente el saldo disponible hasta que la devolución se efectivice.

### 4. 💰 Distribución de Ingresos y Ahorro
- **Regla de Asignación:** Al registrar un ingreso, el usuario puede definir qué porcentaje o suma fija va directo al ahorro (ej. 20% ahorro, 80% gasto corriente).
- **Metas de Ahorro:** Creación de objetivos financieros con barra de progreso visual (ej. "Fondo de emergencia", "Meta moto", "Herramientas de estudio").

### 5. 👤 Perfil y Preferencias
- Datos básicos del usuario y configuración de moneda base (COP $ por defecto).
- Gestión y personalización de categorías e íconos.
- Configuración de privacidad (bloqueo por PIN / biometría).
- Exportación local de respaldos (JSON / CSV).

---

## 🔔 Propuesta de Vinculación de Notificaciones (100% Gratuita)

Uno de los principales diferenciales de **Qash** es capturar movimientos bancarios sin pagar APIs corporativas ni servicios de terceros.

### ¿Cómo funciona la arquitectura gratuita?
1. **API Nativa de Android (`NotificationListenerService`):**
   - El sistema operativo Android ofrece un permiso oficial para que una aplicación lea las notificaciones entrantes de apps autorizadas.
   - Es **100% gratuito**, sin requerir planes empresariales ni servidores intermedios.
2. **Privacidad Total (On-Device Processing):**
   - Las notificaciones de apps financieras (ej. Nequi, Daviplata, Bancolombia, etc.) son procesadas localmente en el teléfono mediante **Expresiones Regulares (Regex)**.
   - **Ningún dato confidencial, clave o token sale del dispositivo**.
3. **Flujo de Usuario:**
   ```mermaid
   sequenceDiagram
       autonumber
       participant AppBanco as Billetera / Banco (Nequi/Daviplata)
       participant Android as Android OS (Notificación)
       participant QashListener as Qash Notification Service
       participant User as Usuario

       AppBanco->>Android: Emite alerta ("Enviaste $15.000 a Juan")
       Android->>QashListener: Captura texto del paquete bancario
       QashListener->>QashListener: Aplica Regex (Monto: $15.000, Tipo: Envío)
       QashListener->>User: Muestra alerta interactiva: "¿Registrar gasto de $15.000?"
       User-->>QashListener: Confirma con 1 toque / Asigna categoría
       QashListener->>QashListener: Registra en Historial y descuenta saldo
   ```

---

## 📐 Alcance del Proyecto

```
┌────────────────────────────────────────────────────────────────────────┐
│                                ALCANCE                                 │
├──────────────────┬───────────────────────┬─────────────────────────────┤
│   FASE 1 (MVP)   │   FASE 2 (AUTOMACIÓN) │    FASE 3 (ANALÍTICA & CLOUD│
├──────────────────┼───────────────────────┼─────────────────────────────┤
│ • Dashboard base │ • NotificationListener│ • Estadísticas avanzadas    │
│ • CRUD Gastos/Ing│   para Nequi/Daviplata│ • Proyecciones de ahorro    │
│ • Historial      │ • Regex Parser local  │ • Exportación PDF / Excel   │
│ • Módulo Préstamo│ • Confirmación rápida │ • Copias de seguridad nube  │
│ • Ahorro básico  │ • Categorización auto │ • Soporte multi-cuenta      │
└──────────────────┴───────────────────────┴─────────────────────────────┘
```

---

## 🛠 Stack Tecnológico Implementado

Para garantizar ejecución multiplataforma (Android, iOS y Web) y almacenamiento local confiable offline-first, Qash implementa actualmente:

| Componente | Tecnología Implementada | Detalles en el Repositorio |
| :--- | :--- | :--- |
| **App Móvil & Web** | **React Native 0.88 + Expo SDK 58 + TypeScript 7** | `App.tsx`, `app.json`, `tsconfig.json` |
| **Almacenamiento Local** | **SQLite (`expo-sqlite`) + AsyncStorage / `expo-secure-store`** | Esquema v1 en `src/database/`, PIN con hash PBKDF2/sal en `SecureStore` (`src/utils/pinSecurity.ts`) |
| **Estilos & UI** | **Tema Claro / Oscuro Dinámico + SVG (`react-native-svg`)** | `src/styles/theme.ts`, `useAppTheme.ts`, `CategoryDonutChart.tsx`, íconos `@expo/vector-icons` |
| **Seguridad & Biometría** | **`expo-local-authentication` + `expo-crypto` + `expo-secure-store`** | Bloqueo por PIN/biometría en `src/modules/auth/PinLockOverlay.tsx` y `ProfileScreen.tsx` |
| **Exportación Local** | **`expo-file-system` + `expo-sharing`** | Respaldo JSON y CSV protegido contra CSV injection |
| **Pruebas Automatizadas** | **Jest 30 + `jest-expo` + Testing Library + `node:sqlite`** | Suite en `src/__tests__/` (`typecheck` + tests unitarios/funcionales) |
| **Notificaciones Bancarias (Módulo A)** | **`NotificationListenerService` nativo en Kotlin + Regex local** | En revisión (`A4`) y desarrollo (`A5`–`A6`) sin servicios ni pasarelas de pago externas |

---

## 🗄 Modelo de Datos Implementado

```mermaid
erDiagram
    USUARIO ||--o{ TRANSACCION : registra
    USUARIO ||--o{ PRESTAMO : administra
    USUARIO ||--o{ META_AHORRO : define
    CATEGORIA ||--o{ TRANSACCION : clasifica
    PRESTAMO ||--o{ ABONO : recibe

    USUARIO {
        int id PK
        string nombre
        string email
        string moneda
        decimal saldo_disponible
        decimal saldo_ahorro
    }

    CATEGORIA {
        int id PK
        string nombre
        string tipo "gasto | ingreso"
        string icono
        string color
    }

    TRANSACCION {
        int id PK
        int usuario_id FK
        int categoria_id FK
        decimal monto
        string tipo "ingreso | gasto"
        string descripcion
        string ubicacion "opcional"
        datetime fecha_registro
        string origen "manual | notificacion"
    }

    PRESTAMO {
        int id PK
        int usuario_id FK
        string tipo "por_cobrar | por_pagar"
        string contacto_nombre
        decimal monto_inicial
        decimal tasa_interes "opcional"
        decimal total_a_pagar
        decimal saldo_pendiente
        string estado "pendiente | abonado | saldado"
        date fecha_pactada
    }

    ABONO {
        int id PK
        int prestamo_id FK
        decimal monto_abonado
        datetime fecha_abono
        string nota
    }

    META_AHORRO {
        int id PK
        int usuario_id FK
        string titulo
        decimal monto_objetivo
        decimal monto_actual
        date fecha_limite
    }
```

---

## 📂 Estructura del Proyecto

```text
Qash/
├── .github/                      # Plantillas de issues y pull requests
├── docs/                         # Contexto, arquitectura, guía GitFlow y regex bancarios
├── src/
│   ├── __tests__/                # Pruebas Jest (esquema SQLite, CRUD, UI funcional, contabilidad)
│   ├── assets/                   # Logos oficiales (icon, adaptive-icon, splash, favicon) y guías
│   ├── components/               # Componentes UI reutilizables (QashCard, PrimaryButton, EmptyState, StatusBadge)
│   ├── context/                  # Estado global y persistencia (QashProvider.tsx)
│   ├── database/                 # Cliente expo-sqlite, migraciones, esquema y seed inicial (A1)
│   ├── modules/
│   │   ├── auth/                 # Perfil, gestión de categorías, exportación y PinLockOverlay (B6)
│   │   ├── dashboard/            # Dashboard dinámico y gráfico circular SVG por categorías (B2)
│   │   ├── expenses/             # Modal FAB rápido (<5s) e historial filtrable (B3)
│   │   ├── loans/                # Préstamos por cobrar/pagar, interés, abonos y saldado (B4)
│   │   ├── savings/              # Regla automática de ahorro (% o fija) y metas (B5)
│   │   └── shared/               # Cálculos contables, validación de snapshot y datos semilla
│   ├── navigation/               # Navegación inferior con FAB central integrado y soporte Web/Móvil (B1)
│   ├── services/
│   │   └── transactions/         # Servicio CRUD SQLite e historial filtrable (A2)
│   ├── styles/                   # Paletas Claro/Oscuro y hook useAppTheme (B1)
│   ├── types/                    # Contratos TypeScript de modelos y servicios
│   └── utils/                    # Formateo monetario (parseAmountInput) y seguridad de PIN (pinSecurity)
├── App.tsx
├── app.json
├── jest.config.js
├── jest.setup.ts
├── package.json
└── tsconfig.json
```

---

## 📋 Estado Actual del Backlog y Módulos

### 🔹 Módulo A: Núcleo Financiero, SQLite & Notificaciones (`Jose`)
- [x] **[A1]** Setup de `expo-sqlite`, contratos TypeScript, esquema relacional offline-first y seed inicial (`src/database/`).
- [x] **[A2]** Servicio CRUD de transacciones e historial filtrable en SQLite (`src/services/transactions/`).
- [ ] **[A3]** Motor contable en SQLite (saldo real, regla automática de ahorro, préstamos y metas) — *PR #6 en revisión / ajustes QA*.
- [ ] **[A4]** Servicio nativo Android (`NotificationListenerService`) + Config Plugin Expo + Bridge RN — *PR #7 en revisión / ajustes QA*.
- [ ] **[A5]** Parser Regex on-device para Nequi, Daviplata y Bancolombia — *Por hacer*.
- [ ] **[A6]** Flujo interactivo de confirmación de notificaciones pendientes — *Por hacer*.

### 🔹 Módulo B: Interfaz Interactiva, Tema Claro/Oscuro & Préstamos (`Edwin`)
- [x] **[B1]** Sistema de diseño Claro/Oscuro, navegación responsiva con FAB integrado en el dock y logos/assets oficiales (`src/assets/logos/`).
- [x] **[B2]** Dashboard interactivo con tarjetas de balance, gráfico SVG por categoría y control de notificaciones.
- [x] **[B3]** Modal FAB de registro rápido (`<5s`) e historial completo con búsqueda, filtro por tipo, categoría y rango de fechas.
- [x] **[B4]** Módulo de préstamos (por cobrar / por pagar), interés opcional (`%` o monto fijo), abonos parciales expandibles y confirmación de saldado.
- [x] **[B5]** Distribución automática de ingresos (`%` o suma fija) y metas de ahorro con barra de progreso y aporte desde saldo disponible.
- [x] **[B6]** Perfil de usuario, categorías personalizadas, bloqueo seguro con PIN en `SecureStore` / biometría y exportación local JSON/CSV.

---

## ⚙️ Comandos de Desarrollo y Pruebas

```bash
# Instalar dependencias
npm install

# Verificar tipado TypeScript estricto
npm run typecheck

# Ejecutar suite de pruebas Jest
npm test -- --no-cache

# Exportar compilado Web (Expo Metro)
npx expo export --platform web

# Levantar en desarrollo
npm start
```

---

## 🤝 Flujo de Trabajo y Buenas Prácticas

1. **Estrategia de Ramas (GitFlow simplificado):**
   - `main`: Código estable y probado para entregas.
   - `develop`: Rama de integración diaria.
   - `feature/<nombre-tarea>`: Ramas independientes para cada funcionalidad (ej. `feature/modulo-prestamos`, `feature/notification-listener`).
2. **Formato de Commits (Conventional Commits):**
   - `feat:` Nueva funcionalidad.
   - `fix:` Corrección de errores.
   - `docs:` Cambios en la documentación.
   - `style:` Cambios visuales o formateo sin alterar lógica.
   - `refactor:` Optimización de código existente.
3. **Pull Requests:** Toda integración a `develop` o `main` debe ser revisada por el otro compañero.

---

## 👥 Autores

- **Jose Esneider Covaleda Hortúa** — [GitHub](https://github.com/covaleda402)
- **Edwin Esquivel** — [GitHub](https://github.com/edwin-esquivel-ADSO)

*Tecnología en Análisis y Desarrollo de Software (ADSO) — SENA*
