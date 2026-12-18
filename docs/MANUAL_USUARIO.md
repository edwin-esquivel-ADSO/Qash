# 📘 Manual de Usuario — Qash

> **Qash** te ayuda a saber exactamente cuánto dinero tienes disponible hoy, cuánto has apartado para ahorrar y qué dinero te deben o debes, sin depender de servidores externos ni compartir tus movimientos bancarios.

---

## 1. Primeros Pasos: Acceso e Independencia de Cuentas

Cada persona en **Qash** tiene su propio espacio privado completamente aislado de otras cuentas en el mismo dispositivo.

1. **Iniciar Sesión:** Ingresa tu correo registrado y tu clave personal (PIN o contraseña). Por seguridad, Qash nunca muestra una lista pública de usuarios registrados.
2. **Registrarse (Crear cuenta nueva):**
   - Escribe tu nombre y un **correo de identidad verificable** (ej. `@gmail.com`, `@outlook.com`, `@hotmail.com`, `@icloud.com`, `@soy.sena.edu.co`, etc.).
   - Elige tu moneda inicial (`COP`, `USD` o `EUR`) y tu método de acceso:
     - **PIN numérico:** 4 a 6 dígitos (evita secuencias fáciles como `0000`, `1234`, `9999`).
     - **Contraseña segura:** mínimo 8 caracteres combinando letras, números y al menos un símbolo (`! @ # $ % *`). Verás una barra de fortaleza en tiempo real.
   - **Llave de Recuperación:** al crear tu cuenta recibirás una llave única (`QASH-XXXX-XXXX-XXXX-XXXX`). Cópiala o guárdala en un lugar seguro y marca la casilla de confirmación antes de entrar; como Qash no usa servidores ni envía correos, es el único mecanismo para restablecer acceso si olvidas tu clave (caduca tras cada uso y genera una nueva automáticamente).
3. **Probar Modo Demo:** permite explorar la app con movimientos de ejemplo sin mezclar datos con cuentas personales.
4. **Tema Claro / Oscuro:** puedes alternar entre tema claro y oscuro desde el portal de acceso o dentro de **Perfil**, conservando tu preferencia.

---

## 2. Pantalla Inicio (Dashboard)

En **Inicio** ves tu fotografía financiera actual en tiempo real:

- **Saldo Disponible Real:** dinero que realmente puedes gastar hoy. Descuenta gastos, ahorro apartado y préstamos pendientes por cobrar, y suma abonos o dinero que te prestaron.
- **Reserva de ahorro libre y Metas:** muestra el dinero que ya separaste para ahorro.
- **Por Cobrar / Por Pagar:** resumen rápido de préstamos activos.
- **Distribución por categorías:** gráfico visual que te indica en qué categorías estás gastando más.
- **Bandeja de alertas bancarias (Android):** cuando está activa y confirmada en tu teléfono, muestra alertas detectadas de **Nequi**, **Daviplata** o **Bancolombia**:
  - Selecciona la categoría y pulsa **Confirmar con 1 toque** para registrarlo al instante.
  - Pulsa **Descartar** si no deseas registrarlo.

---

## 3. Registrar Movimientos (`+`) e Historial

### Registro Rápido (`+`)
1. Toca el botón **`+`** (en móvil) o **`+ Nuevo movimiento`** (en escritorio).
2. Elige **Gasto** o **Ingreso**.
3. Ingresa el **Monto** (sin signo `-`). Si un gasto supera tu saldo disponible actual, verás un aviso preventivo antes de guardar.
4. Selecciona una **Categoría**, añade opcionalmente **Descripción** o **Lugar** (ej. *D1*, *Nequi*, *SENA*), y ajusta la fecha en formato **`DD/MM/AAAA`** si el movimiento fue de otro día.
5. Si es **Ingreso**, Qash muestra en vivo cuánto dinero irá automáticamente a **Ahorro** según tu regla configurada y cuánto quedará disponible.

### Historial
- Busca cualquier movimiento por **descripción**, **lugar**, **nombre de categoría** o **monto exacto**.
- Filtra por tipo (`Todos`, `Ingresos`, `Gastos`), por categoría o usando accesos rápidos de fecha (`Hoy`, `Últ. 7 días`, `Este mes`).
- **Nota sobre «Balance filtrado»:** muestra la resta simple de Ingresos menos Gastos dentro del filtro activo (sin descontar ahorros apartados ni préstamos), por eso puede diferir del **Saldo Disponible Real** de Inicio.
- Desde cada fila puedes **editar** o **eliminar** un movimiento con confirmación previa.

---

## 4. Módulo de Préstamos y Cartera

Controla dinero que prestas y dinero que te prestan sin confundirlo con dinero libre:

- **Presté dinero (`Por cobrar`):** al registrarlo, ese valor sale temporalmente de tu **Saldo Disponible Real** hasta que te lo paguen.
- **Me prestaron (`Por pagar`):** aumenta temporalmente tu saldo disponible actual hasta que realices la devolución.
- **Interés opcional:** puedes dejarlo **Sin interés**, aplicar **% Porcentaje** o sumar un **Monto fijo**.
- **Abonos y Saldado:** registra pagos parciales con historial o liquida la deuda completa en un toque. Cuando el saldo pendiente llega a `0`, el estado cambia a **Saldado**.

---

## 5. Ahorro y Metas

- **Regla automática en ingresos:** configura desde **Ahorro** qué porcentaje (`0%`–`100%`) o qué suma fija deseas apartar automáticamente cada vez que recibas un ingreso.
- **Metas de ahorro:** crea objetivos con monto meta y progreso visual.
- **Aportar a una meta:**
  - **Automático:** usa primero tu reserva libre de ahorro y, si falta, toma la diferencia de tu saldo disponible.
  - **Solo Reserva libre:** usa únicamente dinero que ya estaba apartado en tu reserva de ahorro (sin tocar tu saldo disponible).
- **Eliminar una meta:** si borras una meta con dinero acumulado, ese monto no se pierde: regresa a tu reserva libre y saldo disponible.

---

## 6. Perfil, Seguridad, Huella y Respaldos

- **Avatar y datos básicos:** cambia tu nombre, elige un ícono o sube una foto liviana (la app valida tamaño máximo y limpia metadatos EXIF).
- **Cambio de correo y clave:** requiere estar autenticado y confirmar tu contraseña o PIN actual.
- **Bloqueo y Biometría (Móvil):**
  - Bloqueo automático al enviar la app a segundo plano cuando tienes PIN/contraseña activa.
  - Al activar **Desbloqueo con Huella o Rostro**, Qash comprueba que tu teléfono tenga biometría fuerte configurada y solicita confirmación del sensor real.
  - Al abrir Qash bloqueado en móvil con biometría activa, solicitará tu huella o rostro automáticamente; si cancelas o tras varios intentos fallidos, exige PIN o contraseña.
  - Tras **5 intentos fallidos**, aplica una espera temporal progresiva (`30s`, `60s`, `120s`, `300s`).
- **Exportación local por período (`Todo`, `Este mes`, `Últ. 7 días`, `Hoy`):**
  - **PDF (Lista):** documento con logotipo de Qash, resumen contable, listado de movimientos/préstamos/metas del período y créditos de uso libre.
  - **JSON / CSV:** respaldo portable sin incluir contraseñas, PINs, hashes ni llaves de recuperación.
- **Eliminar cuenta:** borra de forma permanente e irreversible todos tus registros y credenciales locales de esa cuenta.
