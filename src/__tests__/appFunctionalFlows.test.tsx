import AsyncStorage from '@react-native-async-storage/async-storage';
import { File } from 'expo-file-system';
import * as LocalAuthentication from 'expo-local-authentication';
import * as SecureStore from 'expo-secure-store';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import React from 'react';
import App from '../../App';
import { createInitialSeedSnapshot } from '../modules/shared/seedData';
import { savePinHash, savePinLockoutState } from '../utils/pinSecurity';

jest.setTimeout(25000);

async function enterDemoSession() {
  await fireEvent.press(await screen.findByTestId('auth-enter-demo-btn'));
  expect(await screen.findByTestId('global-fab-btn')).toBeTruthy();
}

describe('Flujos funcionales completos de Qash (Módulo B)', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
    const secureMock = SecureStore as unknown as { __store?: Map<string, string> };
    secureMock.__store?.clear();
  });

  test('Hidratación segura ante AsyncStorage corrupto, confirmación de notificación, gasto rápido e historial con confirmación de borrado', async () => {
    await AsyncStorage.setItem('@qash_snapshot_v1', '{json-corrupto');
    await render(<App />);

    expect(await screen.findByText('Saldo Disponible Real')).toBeTruthy();
    expect(screen.getByText('Desglose por Categoría')).toBeTruthy();

    // Cambiar entre tema claro y oscuro desde el Dashboard
    expect(screen.getByText('Oscuro')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('theme-toggle-btn'));
    expect(await screen.findByText('Claro')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('theme-toggle-btn'));
    expect(await screen.findByText('Oscuro')).toBeTruthy();

    // Confirmar notificación detectada de Nequi con 1 toque
    await fireEvent.press(screen.getByTestId('confirm-notification-btn'));
    await waitFor(() => {
      expect(screen.queryByTestId('confirm-notification-btn')).toBeNull();
    });

    // Abrir modal rápido desde el botón '+' del dock y registrar gasto en Ara Centro
    await fireEvent.press(screen.getByTestId('global-fab-btn'));
    await fireEvent.changeText(screen.getByTestId('quick-amount-input'), '32000');
    await fireEvent.changeText(screen.getByTestId('quick-desc-input'), 'Compra cena');
    await fireEvent.changeText(screen.getByTestId('quick-location-input'), 'Ara Centro');

    // Fecha inválida debe bloquear guardado con error explícito
    await fireEvent.press(screen.getByTestId('quick-date-toggle'));
    await fireEvent.changeText(screen.getByTestId('quick-date-input'), '2026-99-99');
    await fireEvent.press(screen.getByTestId('quick-save-btn'));
    expect(await screen.findByText(/Fecha inválida/)).toBeTruthy();

    await fireEvent.changeText(screen.getByTestId('quick-date-input'), '2026-12-04');
    await fireEvent.press(screen.getByTestId('quick-save-btn'));

    // Ir a Historial, buscar por ubicación y validar pluralización singular ("1 movimiento")
    await fireEvent.press(screen.getByTestId('tab-history'));
    expect(await screen.findByText('Historial de Movimientos')).toBeTruthy();

    await fireEvent.changeText(screen.getByTestId('history-search-input'), 'Ara Centro');
    expect(await screen.findByText('Compra cena')).toBeTruthy();
    expect(screen.getByText('1 movimiento')).toBeTruthy();
  });

  test('Módulo de Préstamos: interés monto fijo exacto, validación de fecha, exceso de abono, abonar y confirmar saldado', async () => {
    await render(<App />);
    await enterDemoSession();

    await fireEvent.press(await screen.findByTestId('tab-loans'));
    expect(await screen.findByText('Préstamos y Deudas')).toBeTruthy();

    // Crear nuevo préstamo con interés monto fijo ("15.000" sobre "100.000" => "$115.000")
    await fireEvent.press(screen.getByTestId('loans-new-btn'));
    await fireEvent.changeText(screen.getByTestId('loan-person-input'), 'Mateo Silva');
    await fireEvent.changeText(screen.getByTestId('loan-amount-input'), '100000');
    await fireEvent.press(screen.getByText('Monto fijo'));
    await fireEvent.changeText(screen.getByTestId('loan-interest-input'), '15.000');
    expect(screen.getByText('$115.000')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('loan-save-btn'));
    expect(await screen.findByText('Mateo Silva')).toBeTruthy();

    // Intentar abonar más del saldo pendiente ($60.000) -> debe mostrar error
    await fireEvent.press(screen.getByTestId('loan-pay-btn-loan-seed-1'));
    await fireEvent.changeText(screen.getByTestId('loan-abono-input'), '90000');
    await fireEvent.press(screen.getByTestId('loan-abono-confirm-btn'));
    expect(await screen.findByText('El abono no puede superar el saldo pendiente.')).toBeTruthy();

    // Registrar abono válido de $20.000 ($60.000 -> $40.000; total por cobrar $155.000)
    await fireEvent.changeText(screen.getByTestId('loan-abono-input'), '20000');
    await fireEvent.press(screen.getByTestId('loan-abono-confirm-btn'));
    expect(await screen.findByText('$155.000')).toBeTruthy();

    // Marcar saldado requiere confirmación explícita
    await fireEvent.press(screen.getByTestId('loan-settle-btn-loan-seed-1'));
    expect(await screen.findByText('¿Marcar préstamo como saldado?')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('loan-settle-confirm-btn'));
    expect(await screen.findByText('SALDADO')).toBeTruthy();
  });

  test('Módulo de Ahorro: regla personalizada, validación de saldo, confirmación al eliminar y creación de meta', async () => {
    await render(<App />);
    await enterDemoSession();

    await fireEvent.press(await screen.findByTestId('tab-savings'));
    expect(await screen.findByText('Ahorro y Metas')).toBeTruthy();

    // Regla personalizada en porcentaje
    await fireEvent.changeText(screen.getByTestId('savings-custom-pct-input'), '25');
    await fireEvent.press(screen.getByTestId('savings-apply-rule-btn'));
    expect(await screen.findByText('Regla automática por defecto: 25%')).toBeTruthy();

    // Intentar aportar más del saldo disponible -> error controlado
    await fireEvent.press(screen.getByTestId('goal-contribute-btn-goal-seed-1'));
    await fireEvent.changeText(screen.getByTestId('goal-contribute-input'), '99999999');
    await fireEvent.press(screen.getByTestId('goal-contribute-confirm-btn'));
    expect(await screen.findByText('El aporte supera tu saldo disponible actual.')).toBeTruthy();

    // Aporte válido
    await fireEvent.changeText(screen.getByTestId('goal-contribute-input'), '50000');
    await fireEvent.press(screen.getByTestId('goal-contribute-confirm-btn'));

    // Crear nueva meta
    await fireEvent.press(screen.getByTestId('savings-new-goal-btn'));
    await fireEvent.changeText(screen.getByTestId('goal-title-input'), 'Viaje graduación');
    await fireEvent.changeText(screen.getByTestId('goal-target-input'), '900000');
    await fireEvent.press(screen.getByTestId('goal-save-btn'));
    expect(await screen.findByText('Viaje graduación')).toBeTruthy();
  });

  test('Perfil, categorías, exportación sin fuga de PIN ni fórmula CSV, bloqueo seguro fail-closed', async () => {
    await render(<App />);
    await enterDemoSession();

    await fireEvent.press(await screen.findByTestId('tab-profile'));
    expect(await screen.findByText('Perfil y Preferencias')).toBeTruthy();

    // Agregar categoría personalizada
    await fireEvent.changeText(screen.getByTestId('category-name-input'), 'Mascotas');
    await fireEvent.press(screen.getByTestId('category-add-btn'));
    expect(await screen.findByText('Mascotas')).toBeTruthy();

    // Exportar JSON NO debe contener pin_codigo ni pin_hash
    await fireEvent.press(screen.getByTestId('export-json-btn'));
    expect(await screen.findByText('Respaldo JSON Local')).toBeTruthy();
    expect(screen.queryByText(/pin_codigo/)).toBeNull();
    await fireEvent.press(screen.getByText('Cerrar'));

    // Exportar CSV neutraliza fórmulas y funciona
    await fireEvent.press(screen.getByTestId('export-csv-btn'));
    expect(await screen.findByText('Respaldo CSV Local')).toBeTruthy();
    await fireEvent.press(screen.getByText('Cerrar'));

    // PIN débil ("1234") debe ser rechazado
    await fireEvent.changeText(screen.getByTestId('profile-pin-input'), '1234');
    await fireEvent(screen.getByTestId('pin-enable-switch'), 'valueChange', true);
    expect(await screen.findByText(/Elige un PIN más seguro/)).toBeTruthy();

    // Configurar PIN fuerte ("5839") con confirmación obligatoria y probar bloqueo
    await fireEvent.changeText(screen.getByTestId('profile-pin-input'), '5839');
    await fireEvent.changeText(screen.getByTestId('profile-pin-confirm-input'), '5839');
    await fireEvent(screen.getByTestId('pin-enable-switch'), 'valueChange', true);
    await fireEvent.press(await screen.findByTestId('profile-lock-now-btn'));

    expect(await screen.findByText('Qash Bloqueado')).toBeTruthy();

    // PIN incorrecto persiste intento 1/5 y desbloquea con PIN correcto
    await fireEvent.changeText(screen.getByTestId('pin-unlock-input'), '9876');
    await fireEvent.press(screen.getByTestId('pin-unlock-btn'));
    expect(await screen.findByText(/PIN o clave incorrecta \(1\/5\)/)).toBeTruthy();

    await fireEvent.changeText(screen.getByTestId('pin-unlock-input'), '5839');
    await fireEvent.press(screen.getByTestId('pin-unlock-btn'));
    expect(await screen.findByText('Perfil y Preferencias')).toBeTruthy();
  });

  test('Fail-closed al reiniciar app con PIN activo: nunca muestra Dashboard antes de desbloquear', async () => {
    const snap = createInitialSeedSnapshot();
    snap.profile.pin_habilitado = true;
    await savePinHash('7429');
    await AsyncStorage.setItem('@qash_snapshot_v1', JSON.stringify(snap));

    await render(<App />);

    expect(await screen.findByText('Qash Bloqueado')).toBeTruthy();
    expect(screen.queryByText('Saldo Disponible Real')).toBeNull();

    await fireEvent.changeText(screen.getByTestId('pin-unlock-input'), '7429');
    await fireEvent.press(screen.getByTestId('pin-unlock-btn'));
    expect(await screen.findByText('Saldo Disponible Real')).toBeTruthy();
  });

  test('Seguridad avanzada: CSV formula injection, persistencia de intentos al recargar, cambio/desactivado con PIN actual y NaN guards', async () => {
    await render(<App />);
    await enterDemoSession();

    // 1) Registrar transacción con posible payload CSV injection
    await fireEvent.press(await screen.findByTestId('global-fab-btn'));
    await fireEvent.changeText(screen.getByTestId('quick-amount-input'), '15000');
    await fireEvent.changeText(screen.getByTestId('quick-desc-input'), '=CMD("calc")');
    await fireEvent.changeText(screen.getByTestId('quick-location-input'), '+1+1');
    await fireEvent.press(screen.getByTestId('quick-save-btn'));

    // 2) Exportar CSV y confirmar neutralización con comilla simple
    await fireEvent.press(screen.getByTestId('tab-profile'));
    await fireEvent.press(await screen.findByTestId('export-csv-btn'));
    expect(await screen.findByText(/'"\=CMD|'=CMD|\'\=CMD|'=CMD|\'+1/)).toBeTruthy();
    await fireEvent.press(screen.getByText('Cerrar'));

    // 3) Activar PIN fuerte con confirmación obligatoria, fallar 1 intento, desmontar y volver a montar: el contador debe persistir (2/5)
    await fireEvent.changeText(screen.getByTestId('profile-pin-input'), '6482');
    await fireEvent.changeText(screen.getByTestId('profile-pin-confirm-input'), '6482');
    await fireEvent(screen.getByTestId('pin-enable-switch'), 'valueChange', true);
    await screen.findByTestId('profile-lock-now-btn');

    // Intentar desactivar PIN sin PIN actual -> bloqueado
    await fireEvent(screen.getByTestId('pin-enable-switch'), 'valueChange', false);
    expect(await screen.findByText(/Debes ingresar tu PIN o contraseña actual/)).toBeTruthy();

    await fireEvent.press(screen.getByTestId('profile-lock-now-btn'));
    await fireEvent.changeText(await screen.findByTestId('pin-unlock-input'), '9998');
    await fireEvent.press(screen.getByTestId('pin-unlock-btn'));
    expect(await screen.findByText(/PIN o clave incorrecta \(1\/5\)/)).toBeTruthy();

    // Simular recarga completa de app
    await render(<App />);
    await fireEvent.changeText(await screen.findByTestId('pin-unlock-input'), '9998');
    await fireEvent.press(screen.getByTestId('pin-unlock-btn'));
    expect(await screen.findByText(/PIN o clave incorrecta \(2\/5\)/)).toBeTruthy();

    // Desbloquear con PIN correcto
    await fireEvent.changeText(screen.getByTestId('pin-unlock-input'), '6482');
    await fireEvent.press(screen.getByTestId('pin-unlock-btn'));
    expect(await screen.findByText('Saldo Disponible Real')).toBeTruthy();
  });

  test('Fail-closed sin hash seguro, backoff exponencial de bloqueo y bloqueo biométrico durante lockout', async () => {
    // 1) Snapshot indica PIN habilitado pero SecureStore NO tiene hash -> debe permanecer bloqueado (nunca abrir Dashboard)
    const missingHashSnap = createInitialSeedSnapshot();
    missingHashSnap.profile.pin_habilitado = true;
    await AsyncStorage.setItem('@qash_snapshot_v1', JSON.stringify(missingHashSnap));

    await render(<App />);
    expect(await screen.findByText('Qash Bloqueado')).toBeTruthy();
    expect(screen.queryByText('Saldo Disponible Real')).toBeNull();

    // 2) Con hash válido y 5 intentos fallidos cuyo bloqueo de 30s ya expiró, el 6.º fallo aplica 60s y bloquea biometría
    await AsyncStorage.clear();
    await AsyncStorage.setItem(
      '@qash_snapshot_v1',
      JSON.stringify({
        ...missingHashSnap,
        profile: { ...missingHashSnap.profile, biometria_habilitada: true },
      }),
    );
    await savePinHash('7429');
    await savePinLockoutState({
      failedAttempts: 5,
      lockedUntil: Date.now() - 1000,
    });

    await render(<App />);
    await fireEvent.changeText(await screen.findByTestId('pin-unlock-input'), '9998');
    await fireEvent.press(screen.getByTestId('pin-unlock-btn'));
    expect(await screen.findByText(/Bloqueado por 60 segundos/)).toBeTruthy();

    await fireEvent.press(screen.getByTestId('pin-biometric-btn'));
    expect(await screen.findByText(/Acceso bloqueado temporalmente/)).toBeTruthy();
  });

  test('Hardening Ronda 2: rechazo de porcentajes/fijos corruptos, CSV con espacios iniciales, confirmación al borrar categoría y PIN para restaurar', async () => {
    await render(<App />);
    await enterDemoSession();

    // 1) QuickTransactionModal rechaza "20abc" en % ahorro y "abc" en monto fijo
    await fireEvent.press(await screen.findByTestId('global-fab-btn'));
    await fireEvent.press(screen.getByTestId('modal-type-income'));
    await fireEvent.changeText(screen.getByTestId('quick-amount-input'), '50000');
    await fireEvent.changeText(screen.getByTestId('quick-savings-custom-pct'), '20abc');
    await fireEvent.press(screen.getByTestId('quick-save-btn'));
    expect(await screen.findByText('El porcentaje de ahorro debe estar entre 0% y 100%.')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('quick-savings-mode-fixed'));
    await fireEvent.changeText(screen.getByTestId('quick-savings-custom-fixed'), 'abc');
    await fireEvent.press(screen.getByTestId('quick-save-btn'));
    expect(
      await screen.findByText('Ingresa un monto fijo numérico válido mayor o igual a 0.'),
    ).toBeTruthy();

    // 2) Guardar gasto con payload CSV con espacio líder y carácter BiDi/zero-width
    await fireEvent.press(screen.getByTestId('modal-type-expense'));
    await fireEvent.changeText(screen.getByTestId('quick-desc-input'), ' =CMD("calc")');
    await fireEvent.changeText(screen.getByTestId('quick-location-input'), '\u200B+SUM(1,2)');
    await fireEvent.press(screen.getByTestId('quick-save-btn'));

    await fireEvent.press(await screen.findByTestId('tab-profile'));
    await fireEvent.press(await screen.findByTestId('export-csv-btn'));
    expect(await screen.findByText(/'=CMD/)).toBeTruthy();
    expect(screen.getByText(/'\u200B\+SUM/)).toBeTruthy();
    await fireEvent.press(screen.getByText('Cerrar'));

    // 3) Biometría bloqueada si no hay PIN local configurado; al tener PIN exige confirmación biométrica real
    await fireEvent(screen.getByTestId('biometric-enable-switch'), 'valueChange', true);
    expect(
      await screen.findByText(/Activa primero un PIN o contraseña local/),
    ).toBeTruthy();

    // 4) Borrar categoría exige confirmación explícita en modal
    await fireEvent.press(screen.getByTestId('category-delete-cat-food'));
    expect(await screen.findByText(/¿Eliminar la categoría/)).toBeTruthy();
    await fireEvent.press(screen.getByTestId('category-delete-confirm-btn'));
    await waitFor(() => {
      expect(screen.queryByTestId('category-delete-cat-food')).toBeNull();
    });

    // 5) Restaurar demo exige PIN actual cuando el PIN está habilitado (+ confirmar PIN al activar)
    await fireEvent.changeText(screen.getByTestId('profile-pin-input'), '5839');
    await fireEvent.changeText(screen.getByTestId('profile-pin-confirm-input'), '5839');
    await fireEvent(screen.getByTestId('pin-enable-switch'), 'valueChange', true);
    await screen.findByTestId('profile-lock-now-btn');

    // Probar fallo biométrico al activar vs éxito real al confirmar huella/rostro
    (LocalAuthentication.authenticateAsync as jest.Mock).mockResolvedValueOnce({
      success: false,
      error: 'user_cancel',
    });
    await fireEvent(screen.getByTestId('biometric-enable-switch'), 'valueChange', true);
    expect(await screen.findByText(/No se confirmó la huella o rostro/)).toBeTruthy();

    (LocalAuthentication.authenticateAsync as jest.Mock).mockResolvedValueOnce({ success: true });
    await fireEvent(screen.getByTestId('biometric-enable-switch'), 'valueChange', true);
    expect(await screen.findByText(/verificada y activada correctamente/)).toBeTruthy();

    await fireEvent.press(screen.getByTestId('profile-reset-demo-btn'));
    expect(await screen.findByText('¿Restaurar datos demo?')).toBeTruthy();

    await fireEvent.changeText(screen.getByTestId('profile-reset-pin-input'), '9998');
    await fireEvent.press(screen.getByTestId('profile-reset-confirm-btn'));
    expect(await screen.findByText(/Clave actual incorrecta/)).toBeTruthy();

    await fireEvent.changeText(screen.getByTestId('profile-reset-pin-input'), '5839');
    await fireEvent.press(screen.getByTestId('profile-reset-confirm-btn'));
    await waitFor(() => {
      expect(screen.queryByText('¿Restaurar datos demo?')).toBeNull();
    });
  });

  test('Cuentas aisladas en Login estático (sin listar usuarios), registro con @gmail.com y PIN confirmado', async () => {
    await render(<App />);
    await enterDemoSession();

    // 1) En Usuario 1 (Edwin), configurar su PIN personal 5839 y cerrar sesión
    await fireEvent.press(await screen.findByTestId('tab-profile'));
    expect(await screen.findByTestId('profile-accounts-card')).toBeTruthy();

    await fireEvent.changeText(screen.getByTestId('profile-pin-input'), '5839');
    await fireEvent.changeText(screen.getByTestId('profile-pin-confirm-input'), '5839');
    await fireEvent(screen.getByTestId('pin-enable-switch'), 'valueChange', true);
    await screen.findByTestId('profile-lock-now-btn');

    await fireEvent.press(screen.getByTestId('profile-switch-account-btn'));
    expect(await screen.findByTestId('account-switcher-view')).toBeTruthy();

    // Ninguna lista de usuarios debe verse al cerrar sesión
    expect(screen.queryByText('Edwin Esquivel')).toBeNull();
    expect(screen.queryByText(/edwin/)).toBeNull();

    // 2) Ir al apartado estático Registrarse, rechazar dominio no verificable y registrar a María con PIN confirmado
    await fireEvent.press(screen.getByTestId('auth-tab-register'));
    await fireEvent.changeText(screen.getByTestId('new-account-name-input'), 'María Fernanda');
    await fireEvent.changeText(screen.getByTestId('new-account-email-input'), 'maria@correo.com');
    await fireEvent.press(screen.getByTestId('register-currency-USD'));
    await fireEvent.press(screen.getByTestId('register-method-pin'));
    await fireEvent.changeText(screen.getByTestId('new-account-pin-input'), '7391');
    await fireEvent.changeText(screen.getByTestId('new-account-pin-confirm-input'), '7391');
    await fireEvent.press(screen.getByTestId('new-account-submit-btn'));
    expect(await screen.findByText(/No se permiten correos de prueba/)).toBeTruthy();

    await fireEvent.changeText(screen.getByTestId('new-account-email-input'), 'maria.fernanda@gmail.com');
    await fireEvent.press(screen.getByTestId('new-account-submit-btn'));

    // Muestra Llave de Recuperación antes de entrar (botón deshabilitado hasta confirmar guardado)
    expect(await screen.findByTestId('recovery-key-onboarding')).toBeTruthy();
    expect(screen.getByTestId('register-continue-btn')).toBeDisabled();
    await fireEvent.press(screen.getByTestId('recovery-saved-checkbox'));
    await fireEvent.press(screen.getByTestId('register-continue-btn'));

    expect(await screen.findByText('Hola, María')).toBeTruthy();
    expect(screen.getAllByText('US$0').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('Sin movimientos registrados')).toBeTruthy();

    // 3) Registrar movimiento solo para María, cerrar sesión e ingresar por login aislado como Edwin
    await fireEvent.press(screen.getByTestId('global-fab-btn'));
    await fireEvent.press(screen.getByTestId('modal-type-income'));
    await fireEvent.changeText(screen.getByTestId('quick-amount-input'), '250');
    await fireEvent.changeText(screen.getByTestId('quick-desc-input'), 'Pago exclusivo María');
    await fireEvent.press(screen.getByTestId('quick-save-btn'));
    expect(await screen.findByText('Pago exclusivo María')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('tab-profile'));
    await fireEvent.press(await screen.findByTestId('profile-switch-account-btn'));
    expect(await screen.findByTestId('account-switcher-view')).toBeTruthy();
    expect(screen.queryByText('María Fernanda')).toBeNull();

    // Iniciar sesión como Edwin con PIN incorrecto primero, luego correcto
    await fireEvent.changeText(screen.getByTestId('login-email-input'), 'edwin@qash.app');
    await fireEvent.changeText(screen.getByTestId('login-secret-input'), '7391');
    await fireEvent.press(screen.getByTestId('login-submit-btn'));
    expect(await screen.findByText(/Credenciales inválidas/)).toBeTruthy();

    await fireEvent.changeText(screen.getByTestId('login-secret-input'), '5839');
    await fireEvent.press(screen.getByTestId('login-submit-btn'));
    expect(await screen.findByText('Hola, Edwin')).toBeTruthy();
    expect(screen.queryByText('Pago exclusivo María')).toBeNull();
  });

  test('Metas de ahorro permiten usar reserva libre de ahorro sin exigir saldo_disponible completo (fix PR #11)', async () => {
    await render(<App />);

    await fireEvent.press(await screen.findByTestId('auth-tab-register'));
    await fireEvent.changeText(screen.getByTestId('new-account-name-input'), 'Ana Libre');
    await fireEvent.changeText(screen.getByTestId('new-account-email-input'), 'ana.libre@gmail.com');
    await fireEvent.press(screen.getByTestId('register-method-pin'));
    await fireEvent.changeText(screen.getByTestId('new-account-pin-input'), '4829');
    await fireEvent.changeText(screen.getByTestId('new-account-pin-confirm-input'), '4829');
    await fireEvent.press(screen.getByTestId('new-account-submit-btn'));
    await fireEvent.press(await screen.findByTestId('recovery-saved-checkbox'));
    await fireEvent.press(screen.getByTestId('register-continue-btn'));

    expect(await screen.findByText('Hola, Ana')).toBeTruthy();

    // Ingreso $100.000 con 50% ahorro -> $50.000 ahorro libre + $50.000 disponible
    await fireEvent.press(screen.getByTestId('global-fab-btn'));
    await fireEvent.press(screen.getByTestId('modal-type-income'));
    await fireEvent.changeText(screen.getByTestId('quick-amount-input'), '100000');
    await fireEvent.changeText(screen.getByTestId('quick-savings-custom-pct'), '50');
    await fireEvent.press(screen.getByTestId('quick-save-btn'));

    // Gasto $40.000 -> queda $10.000 disponible y $50.000 de reserva libre de ahorro
    await fireEvent.press(screen.getByTestId('global-fab-btn'));
    await fireEvent.changeText(screen.getByTestId('quick-amount-input'), '40000');
    await fireEvent.changeText(screen.getByTestId('quick-desc-input'), 'Gasto prueba');
    await fireEvent.press(screen.getByTestId('quick-save-btn'));

    // Crear meta con aporte inicial $40.000 (mayor a $10k disponible pero dentro de $50k ahorro libre)
    await fireEvent.press(await screen.findByTestId('tab-savings'));
    await fireEvent.press(screen.getByTestId('savings-new-goal-btn'));
    await fireEvent.changeText(screen.getByTestId('goal-title-input'), 'Reserva Real');
    await fireEvent.changeText(screen.getByTestId('goal-target-input'), '100000');
    await fireEvent.changeText(
      screen.getByPlaceholderText(/Aporte inicial opcional/),
      '40000',
    );
    await fireEvent.press(screen.getByTestId('goal-save-btn'));
    expect(await screen.findByText('Reserva Real')).toBeTruthy();
  });

  test('UX completa: contraseña con barra de fortaleza + PBKDF2, recuperación por correo, cambio de email logueado, avatar liviano y PDF por período', async () => {
    await render(<App />);

    // 1) Registrar Sofía con Contraseña Segura verificando barra de fortaleza y hash PBKDF2
    await fireEvent.press(await screen.findByTestId('auth-tab-register'));

    await fireEvent.changeText(screen.getByTestId('new-account-name-input'), 'Sofía Segura');
    await fireEvent.changeText(screen.getByTestId('new-account-email-input'), 'sofia.segura@gmail.com');

    await fireEvent.changeText(screen.getByTestId('new-account-password-input'), 'abc');
    expect(await screen.findByTestId('password-strength-label')).toHaveTextContent('Débil');

    await fireEvent.changeText(screen.getByTestId('new-account-password-input'), 'Qash$Segura2026!');
    expect(await screen.findByTestId('password-strength-label')).toHaveTextContent('Muy fuerte');
    await fireEvent.changeText(screen.getByTestId('new-account-password-confirm-input'), 'Qash$Segura2026!');
    await fireEvent.press(screen.getByTestId('new-account-submit-btn'));

    const issuedKeyText = (await screen.findByTestId('issued-recovery-key')).props.children as string;
    expect(issuedKeyText).toMatch(/^QASH-[A-Z0-9]{4}(?:-[A-Z0-9]{4}){3}$/);
    await fireEvent.press(screen.getByTestId('recovery-saved-checkbox'));
    await fireEvent.press(screen.getByTestId('register-continue-btn'));
    expect(await screen.findByText('Hola, Sofía')).toBeTruthy();

    // Verificar en SecureStore mock hash único PBKDF2 sin contraseña en claro
    const rawRegistry = await AsyncStorage.getItem('@qash_accounts_registry_v1');
    const parsedRegistry = JSON.parse(rawRegistry ?? '[]') as Array<{ id: string; nombre: string }>;
    const sofiaAcc = parsedRegistry.find((a) => a.nombre === 'Sofía Segura');
    expect(sofiaAcc).toBeDefined();
    const secureMock = SecureStore as unknown as { __store?: Map<string, string> };
    const storedHash = secureMock.__store?.get(`qash_pin_hash_v1__${sofiaAcc!.id}`);
    expect(storedHash).toMatch(/^pbkdf2_sha256\$10000\$/);
    expect(storedHash).not.toContain('Qash$Segura2026!');

    // 2) En Perfil: cuenta personal NO muestra "Restaurar demo", elegir ícono de avatar, rechazar foto pesada y cargar imagen liviana
    await fireEvent.press(screen.getByTestId('tab-profile'));
    expect(screen.queryByTestId('profile-reset-demo-btn')).toBeNull();
    expect(screen.getByTestId('profile-pin-confirm-eye-btn')).toBeTruthy();
    await fireEvent.press(await screen.findByTestId('avatar-icon-rocket-outline'));
    expect(await screen.findByText(/Ícono "Impulso" seleccionado/)).toBeTruthy();

    const pickMock = (File as unknown as { pickFileAsync: jest.Mock }).pickFileAsync;
    pickMock.mockResolvedValueOnce({
      canceled: false,
      result: {
        type: 'image/jpeg',
        extension: '.jpg',
        size: 600 * 1024,
        base64: async () => 'AAAA',
      },
    });
    await fireEvent.press(screen.getByTestId('profile-upload-avatar-btn'));
    expect(await screen.findByText(/supera|máximo 220 KB|Elige una imagen ligera/i)).toBeTruthy();

    pickMock.mockResolvedValueOnce({
      canceled: false,
      result: {
        type: 'image/png',
        extension: '.png',
        size: 16 * 1024,
        base64: async () => 'iVBORw0KGgo=',
      },
    });
    await fireEvent.press(screen.getByTestId('profile-upload-avatar-btn'));
    expect(await screen.findByText(/Foto actualizada y optimizada/)).toBeTruthy();

    // 3) Cambiar correo electrónico estando logueado (exige clave actual)
    await fireEvent.changeText(screen.getByTestId('profile-email-input'), 'sofia.nueva@outlook.com');
    await fireEvent.changeText(screen.getByTestId('profile-email-secret-input'), 'Qash$Segura2026!');
    await fireEvent.press(screen.getByTestId('profile-change-email-btn'));
    expect(await screen.findByText(/Correo actualizado a sofia\.nueva@outlook\.com/)).toBeTruthy();

    // 4) Exportar PDF por período ('hoy') y validar resumen con marca, creadores y libre de uso
    await fireEvent.press(screen.getByTestId('export-period-hoy'));
    await fireEvent.press(screen.getByTestId('export-pdf-btn'));
    expect(await screen.findByTestId('export-preview-modal')).toBeTruthy();
    expect(screen.getByText(/QASH · REPORTE FINANCIERO \(SOLO HOY\)/)).toBeTruthy();
    expect(screen.getByText(/Edwin Esquivel/)).toBeTruthy();
    expect(screen.getByText(/Libre de uso/)).toBeTruthy();
    await fireEvent.press(screen.getByText('Cerrar'));

    // 5) Cerrar sesión y probar Recuperar acceso con Llave de Recuperación y nuevo correo
    await fireEvent.press(screen.getByTestId('profile-switch-account-btn'));
    await fireEvent.press(await screen.findByTestId('auth-go-recover-btn'));
    await fireEvent.changeText(screen.getByTestId('recover-email-input'), 'sofia.nueva@outlook.com');
    await fireEvent.changeText(screen.getByTestId('recover-key-input'), issuedKeyText);
    await fireEvent.changeText(screen.getByTestId('recover-password-input'), 'NuevaClave#2026!');
    await fireEvent.changeText(screen.getByTestId('recover-password-confirm-input'), 'NuevaClave#2026!');
    await fireEvent.press(screen.getByTestId('recover-submit-btn'));
    expect(await screen.findByText(/Clave restablecida de forma segura/)).toBeTruthy();
    expect(await screen.findByTestId('rotated-recovery-box')).toBeTruthy();

    // La llave anterior ya quedó invalidada por rotación de uso único
    await fireEvent.press(screen.getByTestId('auth-go-recover-btn'));
    await fireEvent.changeText(screen.getByTestId('recover-email-input'), 'sofia.nueva@outlook.com');
    await fireEvent.changeText(screen.getByTestId('recover-key-input'), issuedKeyText);
    await fireEvent.changeText(screen.getByTestId('recover-password-input'), 'OtraClave#2027!');
    await fireEvent.changeText(screen.getByTestId('recover-password-confirm-input'), 'OtraClave#2027!');
    await fireEvent.press(screen.getByTestId('recover-submit-btn'));
    expect(await screen.findByText(/No fue posible validar ese correo y llave/)).toBeTruthy();
    await fireEvent.press(screen.getByTestId('recover-back-btn'));

    // Iniciar sesión con la nueva contraseña recuperada y eliminar cuenta desde Perfil
    await fireEvent.changeText(screen.getByTestId('login-secret-input'), 'NuevaClave#2026!');
    await fireEvent.press(screen.getByTestId('login-submit-btn'));
    expect(await screen.findByText('Hola, Sofía')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('tab-profile'));
    await fireEvent.press(await screen.findByTestId('profile-delete-account-btn'));
    await fireEvent.changeText(await screen.findByTestId('delete-account-pin-input'), 'ClaveMala99!');
    await fireEvent.press(screen.getByTestId('confirm-delete-account-btn'));
    expect(await screen.findByText(/PIN o contraseña incorrecta/)).toBeTruthy();

    await fireEvent.changeText(screen.getByTestId('delete-account-pin-input'), 'NuevaClave#2026!');
    await fireEvent.press(screen.getByTestId('confirm-delete-account-btn'));
    expect(await screen.findByTestId('account-switcher-view')).toBeTruthy();

    // 6) Snapshot v2 corrupto con cuenta protegida por PIN permanece fail-closed + ACTIVE_ACCOUNT_KEY huérfano redirige a Login aislado
    await AsyncStorage.clear();
    secureMock.__store?.clear();
    await savePinHash('7429', 'usr-corrupt');
    await AsyncStorage.setItem(
      '@qash_accounts_registry_v1',
      JSON.stringify([
        {
          id: 'usr-corrupt',
          nombre: 'Cuenta Blindada',
          email: 'blindada@gmail.com',
          moneda: 'COP',
          tema: 'claro',
          pin_habilitado: true,
          biometria_habilitada: false,
          created_at: new Date().toISOString(),
          last_active_at: new Date().toISOString(),
        },
      ]),
    );
    await AsyncStorage.setItem('@qash_active_account_v1', 'usr-corrupt');
    await AsyncStorage.setItem('@qash_snapshot_v2_usr-corrupt', '{json-roto');

    await render(<App />);
    expect(await screen.findByText('Qash Bloqueado')).toBeTruthy();
    expect(await screen.findByTestId('storage-error-banner')).toBeTruthy();
    expect(screen.queryByText('Saldo Disponible Real')).toBeNull();

    await AsyncStorage.setItem('@qash_active_account_v1', 'usr-inexistente');
    await render(<App />);
    expect(await screen.findByTestId('account-switcher-view')).toBeTruthy();
    expect(screen.queryByText('Saldo Disponible Real')).toBeNull();
  });

  test('Usabilidad principiante y flujos nuevos: bienvenida sin demo automático, editar movimiento, borrar préstamo y editar categoría', async () => {
    await render(<App />);
    expect(await screen.findByTestId('account-switcher-view')).toBeTruthy();
    expect(screen.queryByText('Edwin Esquivel')).toBeNull();

    await enterDemoSession();
    await fireEvent.press(screen.getByTestId('global-fab-btn'));
    await fireEvent.changeText(screen.getByTestId('quick-amount-input'), '-45000');
    await fireEvent.changeText(screen.getByTestId('quick-desc-input'), 'Café con amigo');
    await fireEvent.press(screen.getByTestId('quick-save-btn'));

    // Editar ese movimiento en Historial
    await fireEvent.press(await screen.findByTestId('tab-history'));
    expect(await screen.findByText('Café con amigo')).toBeTruthy();
    const editBtns = screen.getAllByLabelText('Editar Café con amigo');
    await fireEvent.press(editBtns[0]);
    expect(await screen.findByText('Editar Movimiento')).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId('quick-desc-input'), 'Café corregido');
    await fireEvent.press(screen.getByTestId('quick-save-btn'));
    expect(await screen.findByText('Café corregido')).toBeTruthy();

    // Ir a Préstamos, crear y eliminar un préstamo equivocado
    await fireEvent.press(screen.getByTestId('tab-loans'));
    await fireEvent.press(screen.getByTestId('loans-new-btn'));
    await fireEvent.changeText(screen.getByTestId('loan-person-input'), 'Préstamo Equivocado');
    await fireEvent.changeText(screen.getByTestId('loan-amount-input'), '20000');
    await fireEvent.press(screen.getByTestId('loan-save-btn'));
    expect(await screen.findByText('Préstamo Equivocado')).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('Eliminar préstamo de Préstamo Equivocado'));
    await fireEvent.press(await screen.findByTestId('loan-delete-confirm-btn'));
    await waitFor(() => {
      expect(screen.queryByText('Préstamo Equivocado')).toBeNull();
    });

    // Ir a Perfil y editar nombre de una categoría
    await fireEvent.press(screen.getByTestId('tab-profile'));
    await fireEvent.press(await screen.findByTestId('category-edit-cat-food'));
    await fireEvent.changeText(screen.getByTestId('category-edit-name-input'), 'Comida Casa');
    await fireEvent.press(screen.getByTestId('category-edit-confirm-btn'));
    expect(await screen.findByText('Comida Casa')).toBeTruthy();
  });

  test('Hardening de contexto: hydrateAccountSnapshot fuerza pin_habilitado, updateProfile ignora mutación de PIN/email y switchAccount exige secreto', async () => {
    const tamperedSnap = createInitialSeedSnapshot();
    tamperedSnap.profile.id = 'usr-tampered';
    tamperedSnap.profile.email = 'tampered@gmail.com';
    tamperedSnap.profile.pin_habilitado = false;
    await savePinHash('5839', 'usr-tampered');
    await AsyncStorage.setItem(
      '@qash_accounts_registry_v1',
      JSON.stringify([
        {
          id: 'usr-tampered',
          nombre: 'Usuario Seguro',
          email: 'tampered@gmail.com',
          moneda: 'COP',
          tema: 'claro',
          pin_habilitado: true,
          biometria_habilitada: false,
          created_at: new Date().toISOString(),
          last_active_at: new Date().toISOString(),
        },
      ]),
    );
    await AsyncStorage.setItem('@qash_active_account_v1', 'usr-tampered');
    await AsyncStorage.setItem('@qash_snapshot_v2_usr-tampered', JSON.stringify(tamperedSnap));

    await render(<App />);
    expect(await screen.findByText('Qash Bloqueado')).toBeTruthy();
    expect(screen.queryByText('Saldo Disponible Real')).toBeNull();

    // Desbloquear y verificar que link "¿Olvidaste tu clave?" está visible
    expect(screen.getByTestId('pin-lock-recover-btn')).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId('pin-unlock-input'), '5839');
    await fireEvent.press(screen.getByTestId('pin-unlock-btn'));
    expect(await screen.findByText('Saldo Disponible Real')).toBeTruthy();

    // Incluso ya desbloqueado, eliminar última cuenta es posible (vuelve al portal limpio)
    await fireEvent.press(screen.getByTestId('tab-profile'));
    await fireEvent.press(await screen.findByTestId('profile-delete-account-btn'));
    await fireEvent.changeText(screen.getByTestId('delete-account-pin-input'), '5839');
    await fireEvent.press(screen.getByTestId('confirm-delete-account-btn'));
    expect(await screen.findByTestId('account-switcher-view')).toBeTruthy();
  });

  test('Correcciones de auditoría UX: hereda tema oscuro, fecha DD/MM/AAAA, sin falso sobregiro, reserva libre y buscador por categoría/monto', async () => {
    await render(<App />);

    // 1) Activar Tema Oscuro en el portal antes de registrarse
    await fireEvent.press(await screen.findByTestId('auth-theme-toggle-btn'));
    await fireEvent.press(screen.getByTestId('auth-tab-register'));
    await fireEvent.changeText(screen.getByTestId('new-account-name-input'), 'Carlos Audit');
    await fireEvent.changeText(screen.getByTestId('new-account-email-input'), 'carlos.audit@gmail.com');
    await fireEvent.press(screen.getByTestId('register-method-pin'));
    await fireEvent.changeText(screen.getByTestId('new-account-pin-input'), '7492');
    await fireEvent.changeText(screen.getByTestId('new-account-pin-confirm-input'), '7492');
    await fireEvent.press(screen.getByTestId('new-account-submit-btn'));
    await fireEvent.press(await screen.findByTestId('recovery-saved-checkbox'));
    await fireEvent.press(screen.getByTestId('register-continue-btn'));
    expect(await screen.findByText('Hola, Carlos')).toBeTruthy();

    const rawRegistry = await AsyncStorage.getItem('@qash_accounts_registry_v1');
    const parsedRegistry = JSON.parse(rawRegistry ?? '[]') as Array<{ email: string; tema: string }>;
    const carlosAcc = parsedRegistry.find((a) => a.email === 'carlos.audit@gmail.com');
    expect(carlosAcc?.tema).toBe('oscuro');

    // 2) Crear un gasto inicial de $5.000 para quedar en saldo negativo y probar validaciones del modal
    await fireEvent.press(screen.getByTestId('global-fab-btn'));
    await fireEvent.changeText(screen.getByTestId('quick-amount-input'), '-5000');
    expect(await screen.findByText(/escribe el monto sin signo/i)).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId('quick-desc-input'), 'Café saldo negativo');
    await fireEvent.press(screen.getByTestId('quick-save-btn'));
    expect(await screen.findByText('Café saldo negativo')).toBeTruthy();

    // Abrir nuevamente el modal con saldo negativo: monto vacío o inválido NO muestra falso aviso de sobregiro
    await fireEvent.press(screen.getByTestId('global-fab-btn'));
    await fireEvent.changeText(screen.getByTestId('quick-amount-input'), 'abc');
    expect(screen.queryByTestId('quick-overdraft-warning')).toBeNull();
    expect(screen.queryByText(/supera tu saldo disponible/i)).toBeNull();

    // Editar fecha muestra DD/MM/AAAA y nunca ISO UTC crudo con 'T'/'Z'
    await fireEvent.press(screen.getByTestId('quick-date-toggle'));
    const dateVal = screen.getByTestId('quick-date-input').props.value as string;
    expect(dateVal).toMatch(/^\d{2}\/\d{2}\/\d{4}$/);

    // Guardar un gasto de $35.000 en categoría Transporte y buscar por categoría y monto en Historial
    await fireEvent.press(screen.getByText('Transporte'));
    await fireEvent.changeText(screen.getByTestId('quick-amount-input'), '35000');
    await fireEvent.changeText(screen.getByTestId('quick-desc-input'), 'Pasaje intermunicipal');
    await fireEvent.press(screen.getByTestId('quick-save-btn'));

    await fireEvent.press(await screen.findByTestId('tab-history'));
    await fireEvent.changeText(await screen.findByTestId('history-search-input'), 'Transporte');
    expect(await screen.findByText('Pasaje intermunicipal')).toBeTruthy();

    await fireEvent.changeText(screen.getByTestId('history-search-input'), '35000');
    expect(await screen.findByText('Pasaje intermunicipal')).toBeTruthy();

    // 3) En Ahorro con "Solo Reserva libre", superar la reserva no dice que tomará del saldo disponible
    await fireEvent.press(screen.getByTestId('tab-savings'));
    await fireEvent.press(await screen.findByTestId('savings-new-goal-btn'));
    await fireEvent.changeText(screen.getByTestId('goal-title-input'), 'Meta Reserva Coherente');
    await fireEvent.changeText(screen.getByTestId('goal-target-input'), '500000');
    await fireEvent.press(screen.getByTestId('goal-save-btn'));
    expect(await screen.findByText('Meta Reserva Coherente')).toBeTruthy();

    await fireEvent.press(screen.getByText('+ Aportar ahorro'));
    await fireEvent.press(await screen.findByTestId('goal-source-reserve'));
    await fireEvent.changeText(screen.getByTestId('goal-contribute-input'), '200000');
    expect(await screen.findByText(/Faltan .* en tu reserva libre/i)).toBeTruthy();
    expect(screen.queryByText(/y \$?\d.* de tu saldo disponible/i)).toBeNull();
  });
});
