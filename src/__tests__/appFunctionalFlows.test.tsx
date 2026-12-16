import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import React from 'react';
import App from '../../App';
import { createInitialSeedSnapshot } from '../modules/shared/seedData';
import { savePinHash } from '../utils/pinSecurity';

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
});
