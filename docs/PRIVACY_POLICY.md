# Política de Privacidad de Qash (`privacy-policy`)

**Última actualización:** 16 de diciembre de 2026  
**Responsables del proyecto:** Edwin Esquivel y José Esneider Covaleda Hortúa (`com.adso.qash`)

## 1. Arquitectura 100% Local-First (Sin Servidores ni Nube)
Qash opera completamente dentro del dispositivo del usuario:
- **Sin recopilación remota:** Tus movimientos financieros, categorías, préstamos, metas de ahorro, alertas detectadas y credenciales locales **no se transmiten a servidores externos, analíticas, ni redes publicitarias**.
- **Aislamiento por cuenta:** Cada cuenta registrada en Qash tiene su propio identificador (`usuario_id`) y almacena sus registros contables separados en SQLite local (`qash_local.db`) con integridad referencial estricta y eliminación en cascada (`ON DELETE CASCADE`).

## 2. Seguridad de Acceso, Contraseñas y Biometría
- **Credenciales con Hash Criptográfico:** Tanto el PIN numérico como la contraseña segura (mínimo 8 caracteres combinando letras, números y símbolo) y la llave de recuperación se almacenan exclusivamente como hash `PBKDF2-HMAC-SHA256` con sal aleatoria de 16 bytes en `Expo SecureStore` (**Android Keystore / iOS Keychain**), nunca en texto plano.
- **Límite de Intentos:** Después de 5 intentos fallidos consecutivos en desbloqueo, inicio de sesión, recuperación o eliminación de cuenta, se activa un bloqueo exponencial progresivo (`30s`, `60s`, `120s`, `300s`).
- **Biometría Local (`USE_BIOMETRIC` / `Face ID`):** Se utiliza únicamente mediante las APIs nativas del sistema operativo (`BiometricPrompt` / `LocalAuthentication` nivel fuerte) para confirmar la identidad del propietario del teléfono; Qash nunca accede ni almacena plantillas de huella o rostro.
- **Protección de Pantalla y Respaldos:** En Android, Qash deshabilita copias en la nube (`android:allowBackup="false"`, `fullBackupContent="false"` y reglas `dataExtractionRules`), desactiva tráfico HTTP en claro (`usesCleartextTraffic="false"`) y aplica `FLAG_SECURE` en ventana para impedir capturas de datos financieros.

## 3. Lectura Opcional de Notificaciones Bancarias (`NotificationListenerService`)
Si el usuario habilita explícitamente la captura bancaria y otorga permiso en Ajustes de Android:
- El servicio escucha exclusivamente paquetes oficiales en lista blanca (`Nequi`, `Daviplata`, `Bancolombia / A la Mano`) cuando existe una sesión desbloqueada activa.
- Descarta códigos temporales OTP, mensajes de seguridad, rechazos y promociones, procesa el texto **100% on-device** mediante expresiones regulares locales y purga el búfer al bloquear o cerrar sesión.

## 4. Permisos Bloqueados Explícitamente
Qash bloquea en el manifiesto permisos no requeridos: cámara, micrófono, ubicación precisa/aproximada, contactos, estado telefónico, almacenamiento externo heredado y superposición de pantalla (`SYSTEM_ALERT_WINDOW`).

## 5. Control y Eliminación Total de Datos
Desde **Perfil -> Exportar** puedes descargar tus datos en `PDF`, `JSON` o `CSV`, y desde **Perfil -> Eliminar cuenta** puedes borrar de inmediato e irreversiblemente todos los datos y credenciales hash de tu cuenta en el dispositivo.
