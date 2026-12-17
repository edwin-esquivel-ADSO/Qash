import { Ionicons } from '@expo/vector-icons';
import * as LocalAuthentication from 'expo-local-authentication';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { PrimaryButton } from '../../components/PrimaryButton';
import { radii, spacing, typography, type ThemeColors } from '../../styles/theme';
import { useAppTheme } from '../../styles/useAppTheme';
import {
  clearPinLockoutState,
  hasStoredPinHash,
  loadPinLockoutState,
  MAX_PIN_ATTEMPTS_BEFORE_LOCK,
  recordPinFailureAttempt,
  savePinLockoutState,
  verifyStoredPin,
} from '../../utils/pinSecurity';

interface PinLockOverlayProps {
  userId: string;
  userName?: string;
  userEmail?: string;
  biometriaEnabled?: boolean;
  onUnlock: () => void;
  onSwitchAccount?: () => void;
  onRecoverAccess?: (email?: string) => void;
  onBiometricPromptStateChange?: (active: boolean) => void;
}

export const PinLockOverlay: React.FC<PinLockOverlayProps> = ({
  userId,
  userName,
  userEmail,
  biometriaEnabled = false,
  onUnlock,
  onSwitchAccount,
  onRecoverAccess,
  onBiometricPromptStateChange,
}) => {
  const { colors } = useAppTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const [pinInput, setPinInput] = useState('');
  const [showSecret, setShowSecret] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [failedAttempts, setFailedAttempts] = useState(0);
  const [lockedUntil, setLockedUntil] = useState<number>(0);
  const [stateLoaded, setStateLoaded] = useState(false);
  const [checking, setChecking] = useState(false);
  const [biometricLabel, setBiometricLabel] = useState('Usar Huella / Rostro');
  const mountedRef = useRef(true);
  const autoBiometricTriedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!biometriaEnabled || Platform.OS === 'web') return;
    let active = true;
    (async () => {
      try {
        const types = await LocalAuthentication.supportedAuthenticationTypesAsync?.();
        if (!active || !Array.isArray(types)) return;
        const hasFace = types.includes(LocalAuthentication.AuthenticationType.FACIAL_RECOGNITION);
        const hasFinger = types.includes(LocalAuthentication.AuthenticationType.FINGERPRINT);
        if (hasFace && hasFinger) {
          setBiometricLabel('Usar Huella o Rostro');
        } else if (hasFace) {
          setBiometricLabel('Usar Reconocimiento Facial');
        } else if (hasFinger) {
          setBiometricLabel('Usar Huella Digital');
        }
      } catch {
        // Mantener etiqueta genérica
      }
    })();
    return () => {
      active = false;
    };
  }, [biometriaEnabled]);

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
      const ok = await verifyStoredPin(pinInput, userId);
      if (ok) {
        await clearPinLockoutState(userId);
        if (mountedRef.current) {
          setErrorMsg(null);
          setFailedAttempts(0);
          setLockedUntil(0);
          setPinInput('');
        }
        onUnlock();
        return;
      }

      const failure = await recordPinFailureAttempt(userId);
      if (!mountedRef.current) return;
      setFailedAttempts(failure.failedAttempts);
      if (failure.lockedUntil > Date.now()) {
        setLockedUntil(failure.lockedUntil);
        setErrorMsg(
          `Demasiados intentos fallidos (${failure.failedAttempts}). Bloqueado por ${failure.lockDurationSeconds} segundos.`,
        );
      } else {
        setLockedUntil(0);
        setErrorMsg(`PIN o clave incorrecta (${failure.failedAttempts}/${MAX_PIN_ATTEMPTS_BEFORE_LOCK}).`);
      }
    } catch {
      if (mountedRef.current) {
        setErrorMsg('No se pudo validar el PIN en el almacenamiento seguro del dispositivo.');
      }
    } finally {
      if (mountedRef.current) {
        setChecking(false);
      }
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
      setErrorMsg('En navegador web usa tu PIN o contraseña para desbloquear.');
      return;
    }
    setChecking(true);
    try {
      const hasHash = await hasStoredPinHash(userId);
      if (!hasHash) {
        setErrorMsg(
          'No se encontró la clave segura vinculada en este dispositivo. El acceso permanece bloqueado.',
        );
        return;
      }
      const hasHardware = await LocalAuthentication.hasHardwareAsync();
      const enrolled = await LocalAuthentication.isEnrolledAsync();
      if (!hasHardware || !enrolled) {
        setErrorMsg('Biometría no disponible o sin huella/rostro registrado en el dispositivo. Usa tu clave.');
        return;
      }
      if (typeof LocalAuthentication.getEnrolledLevelAsync === 'function') {
        const level = await LocalAuthentication.getEnrolledLevelAsync();
        const strongLevel =
          LocalAuthentication.SecurityLevel.BIOMETRIC_STRONG ??
          LocalAuthentication.SecurityLevel.BIOMETRIC_WEAK;
        if (level < strongLevel) {
          setErrorMsg(
            'Tu teléfono necesita huella o biometría fuerte configurada en Ajustes. Mientras tanto usa tu clave.',
          );
          return;
        }
      }
      onBiometricPromptStateChange?.(true);
      const res = await LocalAuthentication.authenticateAsync({
        promptMessage: userName ? `Desbloquear Qash (${userName})` : 'Desbloquear Qash',
        cancelLabel: 'Usar PIN o contraseña',
        disableDeviceFallback: true,
        biometricsSecurityLevel: 'strong',
      });
      if (res.success) {
        await clearPinLockoutState(userId);
        if (mountedRef.current) {
          setErrorMsg(null);
          setFailedAttempts(0);
          setLockedUntil(0);
        }
        onUnlock();
      } else if (mountedRef.current) {
        if (res.error === 'lockout') {
          setErrorMsg('Sensor biométrico bloqueado temporalmente por el sistema. Usa tu PIN o contraseña.');
        } else {
          setErrorMsg('Autenticación biométrica cancelada o no reconocida.');
        }
      }
    } catch {
      if (mountedRef.current) {
        setErrorMsg('No se pudo iniciar la biometría. Usa tu PIN o contraseña.');
      }
    } finally {
      onBiometricPromptStateChange?.(false);
      if (mountedRef.current) {
        setChecking(false);
      }
    }
  };

  useEffect(() => {
    if (
      Platform.OS === 'web' ||
      !biometriaEnabled ||
      !stateLoaded ||
      checking ||
      failedAttempts > 0 ||
      lockedUntil > Date.now() ||
      autoBiometricTriedRef.current
    ) {
      return;
    }
    autoBiometricTriedRef.current = true;
    void handleBiometric();
    // Intenta biometría fuerte una sola vez al abrir bloqueo móvil si no hay fallos previos activos
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [biometriaEnabled, failedAttempts, lockedUntil, stateLoaded, userId]);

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
        <View style={styles.inputRow}>
          <View
            style={styles.inputLeftSpacer}
            accessibilityElementsHidden
            importantForAccessibility="no"
          />
          <TextInput
            value={pinInput}
            onChangeText={(val) => {
              setPinInput(val);
              if (errorMsg) setErrorMsg(null);
            }}
            placeholder="PIN o contraseña"
            placeholderTextColor={colors.textMuted}
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="off"
            spellCheck={false}
            secureTextEntry={!showSecret}
            maxLength={64}
            style={[
              styles.input,
              /^\d+$/.test(pinInput.trim()) && pinInput.length > 0 && styles.inputDigitsSpacing,
            ]}
            testID="pin-unlock-input"
          />
          <Pressable
            onPress={() => setShowSecret((s) => !s)}
            style={styles.eyeBtn}
            accessibilityLabel="Mostrar u ocultar clave"
            testID="pin-unlock-eye-btn"
          >
            <Ionicons
              name={showSecret ? 'eye-off-outline' : 'eye-outline'}
              size={20}
              color={colors.textSecondary}
            />
          </Pressable>
        </View>
        {errorMsg && <Text style={styles.error}>{errorMsg}</Text>}
        <PrimaryButton
          label={checking ? 'Verificando...' : 'Desbloquear'}
          onPress={handleCheck}
          disabled={!stateLoaded || checking}
          testID="pin-unlock-btn"
        />
        {biometriaEnabled && Platform.OS !== 'web' && (
          <PrimaryButton
            label={biometricLabel}
            variant="secondary"
            onPress={handleBiometric}
            disabled={!stateLoaded || checking}
            testID="pin-biometric-btn"
          />
        )}
        {onRecoverAccess && (
          <Pressable
            onPress={() => onRecoverAccess(userEmail)}
            style={styles.recoverLinkBtn}
            testID="pin-lock-recover-btn"
          >
            <Text style={styles.recoverLinkText}>¿Olvidaste tu clave? Recuperar acceso</Text>
          </Pressable>
        )}
        {onSwitchAccount && (
          <PrimaryButton
            label="Cerrar sesión"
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
    inputRow: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: colors.background,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: radii.md,
    },
    inputLeftSpacer: {
      width: 44,
    },
    input: {
      flex: 1,
      padding: spacing.md,
      color: colors.textPrimary,
      fontSize: 16,
      textAlign: 'center',
    },
    inputDigitsSpacing: {
      fontSize: 22,
      letterSpacing: 6,
    },
    eyeBtn: {
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
    },
    recoverLinkBtn: {
      alignItems: 'center',
      paddingVertical: spacing.xs,
    },
    recoverLinkText: {
      ...typography.caption,
      color: colors.primary,
      fontWeight: '600',
    },
    error: {
      ...typography.caption,
      color: colors.expense,
      textAlign: 'center',
    },
  });
