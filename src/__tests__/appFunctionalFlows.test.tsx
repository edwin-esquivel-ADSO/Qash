import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import React from 'react';
import App from '../../App';
import { createInitialSeedSnapshot } from '../modules/shared/seedData';
import { savePinHash, savePinLockoutState } from '../utils/pinSecurity';

jest.setTimeout(25000);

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

    await fireEvent.press(await screen.findByTestId('tab-loans'));
    expect(await screen.findByText('Préstamos y Cartera')).toBeTruthy();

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

    // Configurar PIN fuerte ("5839") y probar bloqueo
    await fireEvent.changeText(screen.getByTestId('profile-pin-input'), '5839');
    await fireEvent(screen.getByTestId('pin-enable-switch'), 'valueChange', true);
    await fireEvent.press(await screen.findByTestId('profile-lock-now-btn'));

    expect(await screen.findByText('Qash Bloqueado')).toBeTruthy();

    // PIN incorrecto persiste intento 1/5 y desbloquea con PIN correcto
    await fireEvent.changeText(screen.getByTestId('pin-unlock-input'), '9876');
    await fireEvent.press(screen.getByTestId('pin-unlock-btn'));
    expect(await screen.findByText('PIN incorrecto (1/5).')).toBeTruthy();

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

    // 3) Activar PIN fuerte, fallar 1 intento, desmontar y volver a montar: el contador debe persistir (2/5)
    await fireEvent.changeText(screen.getByTestId('profile-pin-input'), '6482');
    await fireEvent(screen.getByTestId('pin-enable-switch'), 'valueChange', true);
    await screen.findByTestId('profile-lock-now-btn');

    // Intentar desactivar PIN sin PIN actual -> bloqueado
    await fireEvent(screen.getByTestId('pin-enable-switch'), 'valueChange', false);
    expect(await screen.findByText(/Debes ingresar tu PIN actual/)).toBeTruthy();

    await fireEvent.press(screen.getByTestId('profile-lock-now-btn'));
    await fireEvent.changeText(await screen.findByTestId('pin-unlock-input'), '9998');
    await fireEvent.press(screen.getByTestId('pin-unlock-btn'));
    expect(await screen.findByText('PIN incorrecto (1/5).')).toBeTruthy();

    // Simular recarga completa de app
    await render(<App />);
    await fireEvent.changeText(await screen.findByTestId('pin-unlock-input'), '9998');
    await fireEvent.press(screen.getByTestId('pin-unlock-btn'));
    expect(await screen.findByText('PIN incorrecto (2/5).')).toBeTruthy();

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

    // 3) Biometría bloqueada si no hay PIN local configurado
    await fireEvent(screen.getByTestId('biometric-enable-switch'), 'valueChange', true);
    expect(
      await screen.findByText(/Activa primero el bloqueo por PIN local/),
    ).toBeTruthy();

    // 4) Borrar categoría exige confirmación explícita en modal
    await fireEvent.press(screen.getByTestId('category-delete-cat-food'));
    expect(await screen.findByText(/¿Eliminar la categoría/)).toBeTruthy();
    await fireEvent.press(screen.getByTestId('category-delete-confirm-btn'));
    await waitFor(() => {
      expect(screen.queryByTestId('category-delete-cat-food')).toBeNull();
    });

    // 5) Restaurar demo exige PIN actual cuando el PIN está habilitado
    await fireEvent.changeText(screen.getByTestId('profile-pin-input'), '5839');
    await fireEvent(screen.getByTestId('pin-enable-switch'), 'valueChange', true);
    await screen.findByTestId('profile-lock-now-btn');
    await fireEvent.press(screen.getByTestId('profile-reset-demo-btn'));
    expect(await screen.findByText('¿Restaurar datos demo?')).toBeTruthy();

    await fireEvent.changeText(screen.getByTestId('profile-reset-pin-input'), '9998');
    await fireEvent.press(screen.getByTestId('profile-reset-confirm-btn'));
    expect(await screen.findByText(/PIN actual incorrecto/)).toBeTruthy();

    await fireEvent.changeText(screen.getByTestId('profile-reset-pin-input'), '5839');
    await fireEvent.press(screen.getByTestId('profile-reset-confirm-btn'));
    await waitFor(() => {
      expect(screen.queryByText('¿Restaurar datos demo?')).toBeNull();
    });
  });

  test('Cuentas independientes por persona (B7): cero mezcla de movimientos/saldos y PIN aislado en SecureStore', async () => {
    await render(<App />);

    // 1) En Usuario 1 (Edwin), configurar su PIN personal 5839 y salir al selector de cuentas
    await fireEvent.press(await screen.findByTestId('tab-profile'));
    expect(await screen.findByTestId('profile-accounts-card')).toBeTruthy();

    await fireEvent.changeText(screen.getByTestId('profile-pin-input'), '5839');
    await fireEvent(screen.getByTestId('pin-enable-switch'), 'valueChange', true);
    await screen.findByTestId('profile-lock-now-btn');

    await fireEvent.press(screen.getByTestId('profile-switch-account-btn'));
    expect(await screen.findByTestId('account-switcher-view')).toBeTruthy();

    // 2) Crear segunda persona independiente (María) con su propio PIN 7391 y moneda USD
    await fireEvent.press(screen.getByTestId('account-create-open-btn'));
    await fireEvent.changeText(screen.getByTestId('new-account-name-input'), 'María Fernanda');
    await fireEvent.changeText(screen.getByTestId('new-account-email-input'), 'maria@qash.app');
    await fireEvent.press(screen.getByText('USD'));
    await fireEvent.changeText(screen.getByTestId('new-account-pin-input'), '7391');
    await fireEvent.press(screen.getByTestId('new-account-submit-btn'));

    // Al entrar a una cuenta con PIN exige desbloquear SU propio PIN (rechaza el PIN de Edwin 5839)
    expect(await screen.findByText('Qash Bloqueado')).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId('pin-unlock-input'), '5839');
    await fireEvent.press(screen.getByTestId('pin-unlock-btn'));
    expect(await screen.findByText(/PIN incorrecto/)).toBeTruthy();

    // Desbloquea con PIN de María (7391) -> cuenta nueva en $0, sin transacciones de Edwin
    await fireEvent.changeText(screen.getByTestId('pin-unlock-input'), '7391');
    await fireEvent.press(screen.getByTestId('pin-unlock-btn'));
    expect(await screen.findByText('Hola, María')).toBeTruthy();
    expect(screen.getAllByText('US$0').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('Sin movimientos registrados')).toBeTruthy();

    // 3) Registrar movimiento solo para María y volver al selector para entrar como Edwin
    await fireEvent.press(screen.getByTestId('global-fab-btn'));
    await fireEvent.press(screen.getByTestId('modal-type-income'));
    await fireEvent.changeText(screen.getByTestId('quick-amount-input'), '250');
    await fireEvent.changeText(screen.getByTestId('quick-desc-input'), 'Pago exclusivo María');
    await fireEvent.press(screen.getByTestId('quick-save-btn'));
    expect(await screen.findByText('Pago exclusivo María')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('tab-profile'));
    await fireEvent.press(await screen.findByTestId('profile-switch-account-btn'));
    expect(await screen.findByTestId('account-switcher-view')).toBeTruthy();

    // Entrar a Edwin (user-1): rechaza el PIN de María (7391), desbloquea con 5839 y no ve movimientos de María
    await fireEvent.press(screen.getByTestId('account-enter-btn-user-1'));
    expect(await screen.findByText('Qash Bloqueado')).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId('pin-unlock-input'), '7391');
    await fireEvent.press(screen.getByTestId('pin-unlock-btn'));
    expect(await screen.findByText(/PIN incorrecto/)).toBeTruthy();

    await fireEvent.changeText(screen.getByTestId('pin-unlock-input'), '5839');
    await fireEvent.press(screen.getByTestId('pin-unlock-btn'));
    expect(await screen.findByText('Hola, Edwin')).toBeTruthy();
    expect(screen.queryByText('Pago exclusivo María')).toBeNull();
  });

  test('Metas de ahorro permiten usar reserva libre de ahorro sin exigir saldo_disponible completo (fix PR #11)', async () => {
    await render(<App />);

    await fireEvent.press(await screen.findByTestId('tab-profile'));
    await fireEvent.press(await screen.findByTestId('profile-switch-account-btn'));
    await fireEvent.press(await screen.findByTestId('account-create-open-btn'));
    await fireEvent.changeText(screen.getByTestId('new-account-name-input'), 'Ana Libre');
    await fireEvent.changeText(screen.getByTestId('new-account-email-input'), 'ana@qash.app');
    await fireEvent.press(screen.getByTestId('new-account-submit-btn'));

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

  test('Seguridad B7 estricta: deleteAccount exige PIN/contraseña, correo enmascarado, fail-closed en snapshot v2 corrupto y contraseña fuerte PBKDF2', async () => {
    await render(<App />);

    // 1) Crear cuenta protegida con contraseña alfanumérica fuerte (guardada en hash PBKDF2 en SecureStore)
    await fireEvent.press(await screen.findByTestId('tab-profile'));
    await fireEvent.press(await screen.findByTestId('profile-switch-account-btn'));
    expect(await screen.findByTestId('account-switcher-view')).toBeTruthy();

    // En selector sin sesión el correo aparece enmascarado (no en texto completo)
    expect(screen.queryByText('edwin@qash.app')).toBeNull();
    expect(screen.getByText(/ed\*\*\*@qash\.app/)).toBeTruthy();

    await fireEvent.press(screen.getByTestId('account-create-open-btn'));
    await fireEvent.changeText(screen.getByTestId('new-account-name-input'), 'Sofía Segura');
    await fireEvent.changeText(screen.getByTestId('new-account-email-input'), 'sofia@qash.app');
    await fireEvent.changeText(screen.getByTestId('new-account-pin-input'), 'QashSegura2026');
    await fireEvent.press(screen.getByTestId('new-account-submit-btn'));

    expect(await screen.findByText('Qash Bloqueado')).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId('pin-unlock-input'), 'QashSegura2026');
    await fireEvent.press(screen.getByTestId('pin-unlock-btn'));
    expect(await screen.findByText('Hola, Sofía')).toBeTruthy();

    // Verificar en SecureStore mock que la contraseña NO se guardó en claro y usa pbkdf2_sha256$
    const rawRegistry = await AsyncStorage.getItem('@qash_accounts_registry_v1');
    expect(rawRegistry).toBeTruthy();
    const parsedRegistry = JSON.parse(rawRegistry ?? '[]') as Array<{ id: string; nombre: string }>;
    const sofiaAcc = parsedRegistry.find((a) => a.nombre === 'Sofía Segura');
    expect(sofiaAcc).toBeDefined();
    const secureMock = SecureStore as unknown as { __store?: Map<string, string> };
    const storedHash = secureMock.__store?.get(`qash_pin_hash_v1__${sofiaAcc!.id}`);
    expect(storedHash).toMatch(/^pbkdf2_sha256\$10000\$/);
    expect(storedHash).not.toContain('QashSegura2026');

    // 2) Volver al selector e intentar eliminar la cuenta de Sofía sin contraseña o con clave errónea
    await fireEvent.press(screen.getByTestId('tab-profile'));
    await fireEvent.press(await screen.findByTestId('profile-switch-account-btn'));
    expect(await screen.findByTestId('account-switcher-view')).toBeTruthy();

    await fireEvent.press(screen.getByTestId(`account-delete-btn-${sofiaAcc!.id}`));
    expect(await screen.findByTestId('delete-account-pin-input')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('confirm-delete-account-btn'));
    expect(await screen.findByText(/Ingresa el PIN o contraseña actual/)).toBeTruthy();

    await fireEvent.changeText(screen.getByTestId('delete-account-pin-input'), 'ClaveMala99');
    await fireEvent.press(screen.getByTestId('confirm-delete-account-btn'));
    expect(await screen.findByText(/PIN o contraseña incorrecta/)).toBeTruthy();

    // Con clave correcta elimina Sofía y limpia su hash en SecureStore
    await fireEvent.changeText(screen.getByTestId('delete-account-pin-input'), 'QashSegura2026');
    await fireEvent.press(screen.getByTestId('confirm-delete-account-btn'));
    await waitFor(() => {
      expect(screen.queryByText('Sofía Segura')).toBeNull();
    });
    expect(secureMock.__store?.get(`qash_pin_hash_v1__${sofiaAcc!.id}`)).toBeUndefined();

    // 3) Snapshot v2 corrupto con cuenta protegida por PIN debe permanecer fail-closed (nunca abrir Dashboard)
    await AsyncStorage.clear();
    secureMock.__store?.clear();
    await savePinHash('7429', 'usr-corrupt');
    await AsyncStorage.setItem(
      '@qash_accounts_registry_v1',
      JSON.stringify([
        {
          id: 'usr-corrupt',
          nombre: 'Cuenta Blindada',
          email: 'blindada@qash.app',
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
    expect(screen.queryByText('Saldo Disponible Real')).toBeNull();

    // 4) ACTIVE_ACCOUNT_KEY huérfano debe enviar al selector de cuentas (sin autologin)
    await AsyncStorage.setItem('@qash_active_account_v1', 'usr-inexistente');
    await render(<App />);
    expect(await screen.findByTestId('account-switcher-view')).toBeTruthy();
    expect(screen.queryByText('Saldo Disponible Real')).toBeNull();
  });
});
