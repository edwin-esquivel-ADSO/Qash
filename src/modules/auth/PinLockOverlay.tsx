import { Ionicons } from '@expo/vector-icons';
import * as LocalAuthentication from 'expo-local-authentication';
import React, { useEffect, useMemo, useState } from 'react';
import { Platform, StyleSheet, Text, TextInput, View } from 'react-native';
import { PrimaryButton } from '../../components/PrimaryButton';
import { radii, spacing, typography, type ThemeColors } from '../../styles/theme';
import { useAppTheme } from '../../styles/useAppTheme';
import {
  clearPinLockoutState,
  loadPinLockoutState,
  MAX_PIN_ATTEMPTS_BEFORE_LOCK,
  recordPinFailureAttempt,
  savePinLockoutState,
  verifyStoredPin,
} from '../../utils/pinSecurity';

interface PinLockOverlayProps {
  userId: string;
  userName?: string;
  biometriaEnabled?: boolean;
  onUnlock: () => void;
  onSwitchAccount?: () => void;
  onBiometricPromptStateChange?: (active: boolean) => void;
}

export const PinLockOverlay: React.FC<PinLockOverlayProps> = ({
  userId,
  userName,
  biometriaEnabled = false,
  onUnlock,
  onSwitchAccount,
  onBiometricPromptStateChange,
}) => {
  const { colors } = useAppTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const [pinInput, setPinInput] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [failedAttempts, setFailedAttempts] = useState(0);
  const [lockedUntil, setLockedUntil] = useState<number>(0);
  const [stateLoaded, setStateLoaded] = useState(false);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    let active = true;
    setStateLoaded(false);
    setPinInput('');
    setErrorMsg(null);
    (async () => {
      try {
        const persisted = await loadPinLockoutState(userId);
        if (!active) return;
        const now = Date.now();
        setFailedAttempts(persisted.failedAttempts);
        if (persisted.lockedUntil > now) {
          setLockedUntil(persisted.lockedUntil);
          const secs = Math.ceil((persisted.lockedUntil - now) / 1000);
          setErrorMsg(`Demasiados intentos. Espera ${secs}s para intentar de nuevo.`);
        } else if (persisted.lockedUntil > 0) {
          setLockedUntil(0);
          await savePinLockoutState({ failedAttempts: persisted.failedAttempts, lockedUntil: 0 }, userId);
        } else {
          setLockedUntil(0);
        }
        if (active) {
          setStateLoaded(true);
        }
      } catch {
        if (active) {
          setErrorMsg('No se pudo leer el estado de bloqueo seguro.');
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [userId]);

  const handleCheck = async () => {
    if (!stateLoaded || checking) return;
    const now = Date.now();
    if (lockedUntil > now) {
      const secs = Math.ceil((lockedUntil - now) / 1000);
      setErrorMsg(`Demasiados intentos. Espera ${secs}s para intentar de nuevo.`);
      return;
    }

    setChecking(true);
    try {
      const ok = await verifyStoredPin(pinInput.trim(), userId);
      if (ok) {
        setErrorMsg(null);
        setFailedAttempts(0);
        setLockedUntil(0);
        setPinInput('');
        await clearPinLockoutState(userId);
        onUnlock();
        return;
      }

      const failure = await recordPinFailureAttempt(userId);
      setFailedAttempts(failure.failedAttempts);
      if (failure.lockedUntil > Date.now()) {
        setLockedUntil(failure.lockedUntil);
        setErrorMsg(
          `Demasiados intentos fallidos (${failure.failedAttempts}). Bloqueado por ${failure.lockDurationSeconds} segundos.`,
        );
      } else {
        setLockedUntil(0);
        setErrorMsg(`PIN incorrecto (${failure.failedAttempts}/${MAX_PIN_ATTEMPTS_BEFORE_LOCK}).`);
      }
    } catch {
      setErrorMsg('No se pudo validar el PIN en el almacenamiento seguro del dispositivo.');
    } finally {
      setChecking(false);
    }
  };

  const handleBiometric = async () => {
    if (!stateLoaded || checking) return;
    const now = Date.now();
    if (lockedUntil > now) {
      const secs = Math.ceil((lockedUntil - now) / 1000);
      setErrorMsg(`Acceso bloqueado temporalmente. Espera ${secs}s para usar biometría o PIN.`);
      return;
    }
    if (Platform.OS === 'web') {
      setErrorMsg('En navegador web usa tu PIN para desbloquear.');
      return;
    }
    try {
      const hasHardware = await LocalAuthentication.hasHardwareAsync();
      const enrolled = await LocalAuthentication.isEnrolledAsync();
      if (!hasHardware || !enrolled) {
        setErrorMsg('Biometría no disponible o sin huella/rostro registrado. Usa tu PIN.');
        return;
      }
      onBiometricPromptStateChange?.(true);
      const res = await LocalAuthentication.authenticateAsync({
        promptMessage: 'Desbloquear Qash',
        cancelLabel: 'Usar PIN',
        disableDeviceFallback: true,
      });
      if (res.success) {
        setErrorMsg(null);
        setFailedAttempts(0);
        setLockedUntil(0);
        await clearPinLockoutState(userId);
        onUnlock();
      } else {
        setErrorMsg('Autenticación biométrica cancelada.');
      }
    } catch {
      setErrorMsg('No se pudo iniciar la biometría. Usa tu PIN.');
    } finally {
      onBiometricPromptStateChange?.(false);
    }
  };

  return (
    <View style={styles.container}>
      <View style={styles.card}>
        <View style={styles.iconBox}>
          <Ionicons name="lock-closed-outline" size={32} color={colors.primary} />
        </View>
        <Text style={styles.title}>Qash Bloqueado</Text>
        <Text style={styles.subtitle}>
          {userName
            ? `Ingresa el PIN o contraseña de ${userName} para ver sus finanzas`
            : 'Ingresa tu PIN o contraseña para ver tus finanzas'}
        </Text>
        <TextInput
          value={pinInput}
          onChangeText={(val) => {
            setPinInput(val);
            if (errorMsg) setErrorMsg(null);
          }}
          placeholder="PIN o contraseña"
          placeholderTextColor={colors.textMuted}
          autoCapitalize="none"
          secureTextEntry
          maxLength={64}
          style={styles.input}
          testID="pin-unlock-input"
        />
        {errorMsg && <Text style={styles.error}>{errorMsg}</Text>}
        <PrimaryButton
          label={checking ? 'Verificando...' : 'Desbloquear'}
          onPress={handleCheck}
          disabled={!stateLoaded || checking}
          testID="pin-unlock-btn"
        />
        {biometriaEnabled && Platform.OS !== 'web' && (
          <PrimaryButton
            label="Usar Biometría"
            variant="secondary"
            onPress={handleBiometric}
            testID="pin-biometric-btn"
          />
        )}
        {onSwitchAccount && (
          <PrimaryButton
            label="Cambiar de cuenta"
            variant="ghost"
            onPress={onSwitchAccount}
            testID="pin-switch-account-btn"
          />
        )}
      </View>
    </View>
  );
};

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: colors.background,
      alignItems: 'center',
      justifyContent: 'center',
      padding: spacing.xl,
    },
    card: {
      width: '100%',
      maxWidth: 360,
      backgroundColor: colors.surface,
      borderRadius: radii.xl,
      padding: spacing.xl,
      gap: spacing.md,
      borderWidth: 1,
      borderColor: colors.border,
    },
    iconBox: {
      width: 60,
      height: 60,
      borderRadius: 30,
      backgroundColor: colors.primarySoft,
      alignItems: 'center',
      justifyContent: 'center',
      alignSelf: 'center',
    },
    title: {
      ...typography.h1,
      color: colors.textPrimary,
      textAlign: 'center',
    },
    subtitle: {
      ...typography.body,
      color: colors.textSecondary,
      textAlign: 'center',
    },
    input: {
      backgroundColor: colors.background,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: radii.md,
      padding: spacing.md,
      color: colors.textPrimary,
      fontSize: 22,
      textAlign: 'center',
      letterSpacing: 8,
    },
    error: {
      ...typography.caption,
      color: colors.expense,
      textAlign: 'center',
    },
  });
