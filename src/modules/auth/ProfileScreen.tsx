import { Ionicons } from '@expo/vector-icons';
import { Directory, File, Paths } from 'expo-file-system';
import * as LocalAuthentication from 'expo-local-authentication';
import * as Sharing from 'expo-sharing';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Image,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { PasswordStrengthMeter } from '../../components/PasswordStrengthMeter';
import { PrimaryButton } from '../../components/PrimaryButton';
import { QashCard } from '../../components/QashCard';
import { StatusBadge } from '../../components/StatusBadge';
import { UserAvatarBadge } from '../../components/UserAvatarBadge';
import { useQash } from '../../context/QashProvider';
import { DEFAULT_ACCOUNT_ID } from '../../modules/shared/seedData';
import { notificationListenerBridge } from '../../services/notifications/notificationBridge';
import { radii, spacing, typography, type ThemeColors } from '../../styles/theme';
import { useAppTheme } from '../../styles/useAppTheme';
import type {
  AccessMethod,
  CurrencyCode,
  ExportPeriod,
  ThemeMode,
  TransactionType,
} from '../../types/models';
import {
  estimateDataUriBytes,
  formatAvatarSizeKb,
  pickAndOptimizeAvatarImage,
  PREDEFINED_AVATAR_ICONS,
} from '../../utils/avatarHelper';
import { validateTrustedIdentityEmail } from '../../utils/formatters';
import { filterSnapshotForExport } from '../../utils/pdfExport';
import {
  clearPinLockoutState,
  hasStoredPinHash,
  loadPinLockoutState,
  MAX_PIN_ATTEMPTS_BEFORE_LOCK,
  recordPinFailureAttempt,
  validateAccessSecret,
  verifyStoredPin,
} from '../../utils/pinSecurity';

interface ProfileScreenProps {
  onLockNow: () => void;
  onPinConfigured?: () => void;
  onBiometricPromptStateChange?: (active: boolean) => void;
}

const COLOR_SWATCHES = ['#059669', '#0284C7', '#F97316', '#7C3AED', '#EC4899', '#E11D48'];

const EXPORT_PERIODS: Array<{ key: ExportPeriod; label: string }> = [
  { key: 'todo', label: 'Todo' },
  { key: 'mes', label: 'Este mes' },
  { key: 'semana', label: 'Últ. 7 días' },
  { key: 'hoy', label: 'Hoy' },
];

export const ProfileScreen: React.FC<ProfileScreenProps> = ({
  onLockNow,
  onPinConfigured,
  onBiometricPromptStateChange,
}) => {
  const {
    profile,
    categories,
    transactions,
    loans,
    loanPayments,
    savingsGoals,
    pendingNotifications,
    updateProfile,
    configureLocalSecurity,
    setBiometricPreference,
    changeAccountEmail,
    regenerateRecoveryKey,
    addCategory,
    updateCategory,
    deleteCategory,
    exportAsJson,
    exportAsCsv,
    exportAsPdf,
    resetDemoData,
    signOutAccount,
    deleteAccount,
  } = useQash();
  const { colors } = useAppTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const isDemoAccount =
    profile.id === DEFAULT_ACCOUNT_ID || profile.email.toLowerCase().endsWith('@qash.app');
  const hasNativeBankListener = notificationListenerBridge.isSupported();
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Perfil básico y avatar
  const [nombre, setNombre] = useState(profile.nombre);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [currencyNotice, setCurrencyNotice] = useState<string | null>(null);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [avatarStatus, setAvatarStatus] = useState<string | null>(null);
  const [avatarError, setAvatarError] = useState<string | null>(null);

  // Cambio de correo estando logueado
  const [nextEmail, setNextEmail] = useState(profile.email);
  const [emailCurrentSecret, setEmailCurrentSecret] = useState('');
  const [showEmailSecret, setShowEmailSecret] = useState(false);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [emailSuccess, setEmailSuccess] = useState<string | null>(null);
  const [emailBusy, setEmailBusy] = useState(false);

  // Seguridad: PIN vs Contraseña segura + recuperación + biometría
  const [securityMethod, setSecurityMethod] = useState<AccessMethod>(
    profile.auth_method ?? 'pin',
  );
  const [currentPinInput, setCurrentPinInput] = useState('');
  const [newPinInput, setNewPinInput] = useState('');
  const [confirmPinInput, setConfirmPinInput] = useState('');
  const [showCurrentPin, setShowCurrentPin] = useState(false);
  const [showNewPin, setShowNewPin] = useState(false);
  const [showConfirmNewPin, setShowConfirmNewPin] = useState(false);
  const [hasPinConfigured, setHasPinConfigured] = useState(profile.pin_habilitado);
  const [pinError, setPinError] = useState<string | null>(null);
  const [pinSuccess, setPinSuccess] = useState<string | null>(null);
  const [pinBusy, setPinBusy] = useState(false);
  const [revealedRecoveryKey, setRevealedRecoveryKey] = useState<string | null>(null);
  const [hideRecoveryValue, setHideRecoveryValue] = useState(false);
  const [copiedRecoveryNotice, setCopiedRecoveryNotice] = useState<string | null>(null);
  const [recoveryError, setRecoveryError] = useState<string | null>(null);
  const [biometricStatus, setBiometricStatus] = useState<string | null>(null);
  const [biometricBusy, setBiometricBusy] = useState(false);

  // Categorías
  const [catName, setCatName] = useState('');
  const [catType, setCatType] = useState<TransactionType>('gasto');
  const [catColor, setCatColor] = useState(COLOR_SWATCHES[0]);
  const [catError, setCatError] = useState<string | null>(null);
  const [editCategoryTarget, setEditCategoryTarget] = useState<{
    id: string;
    nombre: string;
    color: string;
  } | null>(null);
  const [editCatName, setEditCatName] = useState('');
  const [editCatColor, setEditCatColor] = useState(COLOR_SWATCHES[0]);

  // Exportación local JSON/CSV/PDF por período
  const [exportPeriod, setExportPeriod] = useState<ExportPeriod>('todo');
  const [exportPreview, setExportPreview] = useState<{
    title: string;
    content: string;
    isPdf?: boolean;
  } | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportCopiedMsg, setExportCopiedMsg] = useState<string | null>(null);

  // Modales destructivos protegidos
  const [resetModalOpen, setResetModalOpen] = useState(false);
  const [resetPinInput, setResetPinInput] = useState('');
  const [resetError, setResetError] = useState<string | null>(null);
  const [deleteAccountOpen, setDeleteAccountOpen] = useState(false);
  const [deleteSecretInput, setDeleteSecretInput] = useState('');
  const [deleteAccountError, setDeleteAccountError] = useState<string | null>(null);
  const [deleteCategoryTarget, setDeleteCategoryTarget] = useState<{
    id: string;
    nombre: string;
  } | null>(null);

  useEffect(() => {
    setNombre(profile.nombre);
    setNextEmail(profile.email);
    if (profile.auth_method) {
      setSecurityMethod(profile.auth_method);
    }
  }, [profile.nombre, profile.email, profile.auth_method]);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const configured = await hasStoredPinHash(profile.id);
        if (active) {
          setHasPinConfigured(configured || profile.pin_habilitado);
        }
      } catch {
        if (active) {
          setHasPinConfigured(profile.pin_habilitado);
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [profile.id, profile.pin_habilitado]);

  const filteredExportCounts = useMemo(
    () =>
      filterSnapshotForExport(
        {
          profile,
          categories,
          transactions,
          loans,
          loanPayments,
          savingsGoals,
          pendingNotifications,
        },
        exportPeriod,
      ),
    [
      profile,
      categories,
      transactions,
      loans,
      loanPayments,
      savingsGoals,
      pendingNotifications,
      exportPeriod,
    ],
  );

  const customAvatarSizeLabel = useMemo(() => {
    if (!profile.avatar_imagen_uri) return null;
    return formatAvatarSizeKb(estimateDataUriBytes(profile.avatar_imagen_uri));
  }, [profile.avatar_imagen_uri]);

  const handleSaveProfile = () => {
    const cleanName = nombre.trim();
    if (!cleanName) {
      setProfileError('El nombre no puede estar vacío.');
      return;
    }

    setProfileError(null);
    updateProfile({ nombre: cleanName });
    setSavedMsg('Nombre y moneda guardados localmente.');
    setTimeout(() => {
      if (mountedRef.current) setSavedMsg(null);
    }, 2500);
  };

  const handleUploadAvatar = async () => {
    if (avatarBusy) return;
    setAvatarBusy(true);
    setAvatarError(null);
    setAvatarStatus(null);
    try {
      const picked = await pickAndOptimizeAvatarImage();
      if (!mountedRef.current || picked.canceled) return;
      if (!picked.ok || !picked.dataUri) {
        setAvatarError(picked.error ?? 'No se pudo cargar la imagen.');
        return;
      }
      updateProfile({ avatar_imagen_uri: picked.dataUri });
      const kbLabel = formatAvatarSizeKb(picked.sizeBytes ?? estimateDataUriBytes(picked.dataUri));
      setAvatarStatus(`Foto actualizada y optimizada (${kbLabel}).`);
    } finally {
      if (mountedRef.current) {
        setAvatarBusy(false);
      }
    }
  };

  const handleUpdateEmail = async () => {
    if (emailBusy) return;
    setEmailError(null);
    setEmailSuccess(null);

    const check = validateTrustedIdentityEmail(nextEmail);
    if (!check.valid || !check.normalized) {
      setEmailError(check.error ?? 'Ingresa un correo electrónico válido.');
      return;
    }

    setEmailBusy(true);
    try {
      const res = await changeAccountEmail(check.normalized, emailCurrentSecret);
      if (!mountedRef.current) return;
      if (!res.ok) {
        setEmailError(res.error ?? 'No se pudo cambiar el correo.');
        return;
      }
      setEmailCurrentSecret('');
      setEmailSuccess(`Correo actualizado a ${check.normalized}.`);
    } finally {
      if (mountedRef.current) {
        setEmailBusy(false);
      }
    }
  };

  const verifyCurrentPinWithLockout = async (
    candidate: string,
    onError: (msg: string) => void,
  ): Promise<boolean> => {
    if (!candidate.trim()) {
      onError('Debes ingresar tu PIN o contraseña actual para continuar.');
      return false;
    }
    try {
      const lockState = await loadPinLockoutState(profile.id);
      const now = Date.now();
      if (lockState.lockedUntil > now) {
        const secs = Math.ceil((lockState.lockedUntil - now) / 1000);
        onError(`Demasiados intentos. Espera ${secs}s para intentar de nuevo.`);
        return false;
      }

      const ok = await verifyStoredPin(candidate, profile.id);
      if (!ok) {
        const failure = await recordPinFailureAttempt(profile.id);
        if (failure.lockedUntil > Date.now()) {
          onError(
            `Clave actual incorrecta (${failure.failedAttempts}). Bloqueado temporalmente por ${failure.lockDurationSeconds}s.`,
          );
        } else {
          onError(
            `Clave actual incorrecta (${failure.failedAttempts}/${MAX_PIN_ATTEMPTS_BEFORE_LOCK}).`,
          );
        }
        return false;
      }
      await clearPinLockoutState(profile.id);
      return true;
    } catch {
      onError('No se pudo validar tu clave en el almacenamiento seguro del dispositivo.');
      return false;
    }
  };

  const saveValidatedNewSecret = async (): Promise<boolean> => {
    const validation = validateAccessSecret(newPinInput, securityMethod);
    if (!validation.valid || !validation.clean) {
      setPinError(
        validation.error ?? 'Define primero un PIN (4-6 dígitos) o contraseña segura.',
      );
      return false;
    }
    const confirmMatches =
      securityMethod === 'pin'
        ? confirmPinInput.trim() === validation.clean
        : confirmPinInput === validation.clean;
    if (!confirmMatches) {
      setPinError(
        securityMethod === 'pin'
          ? 'Confirma el mismo PIN numérico en ambos campos.'
          : 'La confirmación de la contraseña no coincide.',
      );
      return false;
    }

    const res = await configureLocalSecurity({
      enable: true,
      method: securityMethod,
      newSecret: validation.clean,
      currentSecret: currentPinInput,
    });
    if (!mountedRef.current) return false;
    if (!res.ok) {
      setPinError(res.error ?? 'No se pudo guardar tu clave segura.');
      return false;
    }
    setHasPinConfigured(true);
    setCurrentPinInput('');
    setNewPinInput('');
    setConfirmPinInput('');
    onPinConfigured?.();
    return true;
  };

  const handleTogglePinSwitch = async (enable: boolean) => {
    if (pinBusy) return;
    setPinBusy(true);
    setPinError(null);
    setPinSuccess(null);

    try {
      if (enable) {
        const saved = await saveValidatedNewSecret();
        if (saved && mountedRef.current) {
          setPinSuccess(
            securityMethod === 'pin'
              ? 'PIN guardado con cifrado local y bloqueo activado.'
              : 'Contraseña segura guardada y bloqueo activado.',
          );
        }
        return;
      }

      const res = await configureLocalSecurity({
        enable: false,
        method: securityMethod,
        currentSecret: currentPinInput,
      });
      if (!mountedRef.current) return;
      if (!res.ok) {
        setPinError(res.error ?? 'No se pudo desactivar el bloqueo local.');
        return;
      }
      setHasPinConfigured(false);
      setCurrentPinInput('');
      setNewPinInput('');
      setConfirmPinInput('');
      setPinSuccess('Bloqueo local desactivado.');
    } finally {
      if (mountedRef.current) {
        setPinBusy(false);
      }
    }
  };

  const handleUpdatePinOnly = async () => {
    if (pinBusy) return;
    setPinBusy(true);
    setPinError(null);
    setPinSuccess(null);
    try {
      const saved = await saveValidatedNewSecret();
      if (saved && mountedRef.current) {
        setPinSuccess(
          securityMethod === 'pin'
            ? 'PIN actualizado correctamente en el dispositivo.'
            : 'Contraseña segura actualizada en el dispositivo.',
        );
      }
    } finally {
      if (mountedRef.current) {
        setPinBusy(false);
      }
    }
  };

  const handleRegenerateRecovery = async () => {
    if (pinBusy) return;
    setPinBusy(true);
    setRecoveryError(null);
    setCopiedRecoveryNotice(null);
    setHideRecoveryValue(false);
    setRevealedRecoveryKey(null);
    try {
      const res = await regenerateRecoveryKey(currentPinInput);
      if (!mountedRef.current) return;
      if (!res.ok || !res.recoveryKey) {
        setRecoveryError(res.error ?? 'No se pudo generar una nueva llave de recuperación.');
        return;
      }
      setCurrentPinInput('');
      setRevealedRecoveryKey(res.recoveryKey);
    } finally {
      if (mountedRef.current) {
        setPinBusy(false);
      }
    }
  };

  const handleCopyText = async (text: string, onDone: (msg: string) => void) => {
    try {
      if (Platform.OS === 'web' && typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        onDone('¡Copiado al portapapeles!');
      } else {
        await Share.share({ message: text });
        onDone('Listo en menú compartir.');
      }
    } catch {
      onDone('Selecciona y copia el texto.');
    }
  };

  const handleToggleBiometrics = async (enabled: boolean) => {
    if (biometricBusy) return;
    if (!enabled) {
      setBiometricPreference(false);
      setBiometricStatus('Desbloqueo biométrico desactivado.');
      return;
    }
    if (!profile.pin_habilitado && !hasPinConfigured) {
      setBiometricPreference(false);
      setBiometricStatus('Activa primero un PIN o contraseña local antes de habilitar la biometría.');
      return;
    }
    if (Platform.OS === 'web') {
      setBiometricPreference(false);
      setBiometricStatus('La biometría solo funciona en dispositivos móviles Android/iOS.');
      return;
    }

    setBiometricBusy(true);
    setBiometricStatus('Verificando sensor biométrico del teléfono...');
    try {
      const compatible = await LocalAuthentication.hasHardwareAsync();
      if (!compatible) {
        if (!mountedRef.current) return;
        setBiometricPreference(false);
        setBiometricStatus('Este dispositivo no cuenta con lector de huella o reconocimiento facial.');
        return;
      }

      const enrolled = await LocalAuthentication.isEnrolledAsync();
      if (!enrolled) {
        if (!mountedRef.current) return;
        setBiometricPreference(false);
        setBiometricStatus(
          'No hay huella o rostro registrado en los ajustes de seguridad de este dispositivo.',
        );
        return;
      }

      if (typeof LocalAuthentication.getEnrolledLevelAsync === 'function') {
        const level = await LocalAuthentication.getEnrolledLevelAsync();
        const strongLevel =
          LocalAuthentication.SecurityLevel.BIOMETRIC_STRONG ??
          LocalAuthentication.SecurityLevel.BIOMETRIC_WEAK;
        if (level < strongLevel) {
          if (!mountedRef.current) return;
          setBiometricPreference(false);
          setBiometricStatus(
            'Tu teléfono necesita biometría fuerte (huella/sensor clase 3) configurada en Ajustes.',
          );
          return;
        }
      }

      let sensorText = 'Huella o Rostro';
      if (typeof LocalAuthentication.supportedAuthenticationTypesAsync === 'function') {
        const types = await LocalAuthentication.supportedAuthenticationTypesAsync();
        const hasFace = types.includes(LocalAuthentication.AuthenticationType.FACIAL_RECOGNITION);
        const hasFinger = types.includes(LocalAuthentication.AuthenticationType.FINGERPRINT);
        if (hasFace && !hasFinger) sensorText = 'Reconocimiento Facial';
        else if (hasFinger && !hasFace) sensorText = 'Huella Digital';
      }

      // Exigir prueba real del sensor antes de activar en móvil con biometría fuerte Clase 3
      onBiometricPromptStateChange?.(true);
      const authResult = await LocalAuthentication.authenticateAsync({
        promptMessage: `Confirma tu ${sensorText.toLowerCase()} para activar en Qash`,
        cancelLabel: 'Cancelar',
        disableDeviceFallback: true,
        biometricsSecurityLevel: 'strong',
      });

      if (!mountedRef.current) return;
      if (!authResult.success) {
        setBiometricPreference(false);
        setBiometricStatus(
          authResult.error === 'lockout'
            ? 'Sensor biométrico bloqueado temporalmente por el dispositivo.'
            : 'No se confirmó la huella o rostro; la biometría no fue activada.',
        );
        return;
      }

      setBiometricPreference(true);
      setBiometricStatus(`Biometría (${sensorText}) verificada y activada correctamente.`);
    } catch {
      if (mountedRef.current) {
        setBiometricPreference(false);
        setBiometricStatus('No fue posible validar el sensor biométrico del dispositivo.');
      }
    } finally {
      onBiometricPromptStateChange?.(false);
      if (mountedRef.current) {
        setBiometricBusy(false);
      }
    }
  };

  const handleAddCategory = () => {
    if (!catName.trim()) {
      setCatError('Escribe un nombre para la categoría.');
      return;
    }
    setCatError(null);
    addCategory({
      nombre: catName,
      tipo: catType,
      icono: catType === 'gasto' ? 'pricetag-outline' : 'cash-outline',
      color: catColor,
    });
    setCatName('');
  };

  const confirmDeleteCategory = () => {
    if (!deleteCategoryTarget) return;
    const result = deleteCategory(deleteCategoryTarget.id);
    if (!result.ok) {
      setCatError(result.error ?? 'No se pudo eliminar la categoría.');
    } else {
      setCatError(null);
    }
    setDeleteCategoryTarget(null);
  };

  const prepareNativeExportFile = (filename: string): File => {
    const dir = new Directory(Paths.cache, 'qash-exports');
    try {
      if (!dir.exists) {
        dir.create({ intermediates: true, idempotent: true });
      }
      const targetFile = new File(dir, filename);
      targetFile.create({ overwrite: true });
      return targetFile;
    } catch {
      const fallbackFile = new File(Paths.cache, filename);
      fallbackFile.create({ overwrite: true });
      return fallbackFile;
    }
  };

  const handleExport = async (kind: 'json' | 'csv' | 'pdf') => {
    setExportError(null);
    setExportCopiedMsg(null);
    if (kind === 'pdf') {
      const pdfReport = exportAsPdf(exportPeriod);
      if (Platform.OS === 'web' && typeof document !== 'undefined') {
        try {
          const pdfBytesCopy = Uint8Array.from(pdfReport.bytes);
          const blob = new Blob([pdfBytesCopy.buffer], { type: 'application/pdf' });
          const url = URL.createObjectURL(blob);
          const link = document.createElement('a');
          link.href = url;
          link.download = pdfReport.filename;
          document.body.appendChild(link);
          link.click();
          document.body.removeChild(link);
          const revokeTimer = setTimeout(() => URL.revokeObjectURL(url), 1500) as unknown as {
            unref?: () => void;
          };
          revokeTimer?.unref?.();
        } catch {
          setExportError('No se pudo descargar el PDF en el navegador; revisa el resumen local.');
        }
      } else {
        try {
          const tempFile = prepareNativeExportFile(pdfReport.filename);
          await tempFile.write(pdfReport.bytes);
          if (await Sharing.isAvailableAsync()) {
            await Sharing.shareAsync(tempFile.uri, {
              mimeType: 'application/pdf',
              UTI: 'com.adobe.pdf',
            });
          }
        } catch {
          setExportError('No se pudo compartir el archivo PDF desde el almacenamiento local.');
        }
      }
      setExportPreview({
        title: `Reporte PDF Qash (${pdfReport.filename})`,
        content: pdfReport.summaryText,
        isPdf: true,
      });
      return;
    }

    const content = kind === 'json' ? exportAsJson(exportPeriod) : exportAsCsv(exportPeriod);
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      try {
        const blob = new Blob([content], {
          type: kind === 'json' ? 'application/json' : 'text/csv;charset=utf-8;',
        });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `qash-respaldo-${exportPeriod}.${kind}`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        const revokeTimer = setTimeout(() => URL.revokeObjectURL(url), 1500) as unknown as {
          unref?: () => void;
        };
        revokeTimer?.unref?.();
      } catch {
        setExportError(
          'No se pudo iniciar la descarga automática en el navegador; revisa la vista previa local.',
        );
      }
    } else {
      try {
        const tempFile = prepareNativeExportFile(`qash-respaldo-${exportPeriod}.${kind}`);
        await tempFile.write(content);
        if (await Sharing.isAvailableAsync()) {
          await Sharing.shareAsync(tempFile.uri, {
            mimeType: kind === 'json' ? 'application/json' : 'text/csv',
          });
        }
      } catch {
        setExportError(
          'No se pudo compartir el respaldo desde caché; revisa la vista previa local.',
        );
      }
    }
    setExportPreview({
      title: kind === 'json' ? 'Respaldo JSON Local' : 'Respaldo CSV Local',
      content,
    });
  };

  const activeTheme = profile.tema ?? 'claro';

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      showsVerticalScrollIndicator={false}
    >
      <Text style={styles.title}>Perfil y Preferencias</Text>
      <Text style={styles.subtitle}>
        Tu identidad privada, avatar, seguridad local, categorías y reportes PDF/JSON/CSV
      </Text>

      {/* Sesión privada y acceso aislado */}
      <QashCard style={styles.card} testID="profile-accounts-card">
        <View style={styles.switchRow}>
          <UserAvatarBadge
            name={profile.nombre}
            imageUri={profile.avatar_imagen_uri}
            iconName={profile.avatar_icono}
            size={50}
          />
          <View style={{ flex: 1 }}>
            <Text style={styles.cardTitle}>{profile.nombre}</Text>
            <Text style={styles.switchHint}>{profile.email}</Text>
          </View>
          <StatusBadge label="Privada y Aislada" tone="success" />
        </View>
        <Text style={styles.switchHint}>
          Tu información permanece aislada en este dispositivo sin mostrar otros perfiles al cerrar
          sesión.
        </Text>
        <PrimaryButton
          label="Cerrar sesión"
          variant="secondary"
          onPress={() => {
            void signOutAccount();
          }}
          testID="profile-switch-account-btn"
        />
      </QashCard>

      {/* Avatar personalizable: Íconos disponibles o foto liviana */}
      <QashCard style={styles.card} testID="profile-avatar-card">
        <View style={styles.switchRow}>
          <View style={{ flex: 1 }}>
            <Text style={styles.cardTitle}>Ícono o Foto de Perfil</Text>
            <Text style={styles.switchHint}>
              Elige un ícono de Qash o sube una imagen liviana (máx. 220 KB)
            </Text>
          </View>
          {customAvatarSizeLabel && (
            <StatusBadge label={`Foto ${customAvatarSizeLabel}`} tone="neutral" />
          )}
        </View>

        <View style={styles.avatarGrid}>
          {PREDEFINED_AVATAR_ICONS.map((opt) => {
            const active = !profile.avatar_imagen_uri && (profile.avatar_icono ?? 'wallet-outline') === opt.id;
            return (
              <Pressable
                key={opt.id}
                onPress={() => {
                  setAvatarError(null);
                  updateProfile({ avatar_icono: opt.id, avatar_imagen_uri: '' });
                  setAvatarStatus(`Ícono "${opt.label}" seleccionado.`);
                }}
                style={[styles.avatarIconBtn, active && styles.avatarIconBtnActive]}
                testID={`avatar-icon-${opt.id}`}
              >
                <Ionicons
                  name={opt.id}
                  size={20}
                  color={active ? colors.primary : colors.textSecondary}
                />
                <Text style={[styles.avatarIconLabel, active && styles.chipTextActive]}>
                  {opt.label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        <View style={styles.rowGap}>
          <PrimaryButton
            label={avatarBusy ? 'Optimizando...' : 'Subir imagen liviana'}
            variant="secondary"
            onPress={() => {
              void handleUploadAvatar();
            }}
            disabled={avatarBusy}
            style={{ flex: 1 }}
            testID="profile-upload-avatar-btn"
          />
          {profile.avatar_imagen_uri && (
            <PrimaryButton
              label="Quitar foto"
              variant="ghost"
              onPress={() => {
                updateProfile({ avatar_imagen_uri: '' });
                setAvatarStatus('Se restauró el ícono de perfil.');
              }}
              testID="profile-clear-avatar-btn"
            />
          )}
        </View>
        {avatarError && <Text style={styles.errorText}>{avatarError}</Text>}
        {avatarStatus && <Text style={styles.infoText}>{avatarStatus}</Text>}
      </QashCard>

      {/* Apariencia / Tema Claro & Oscuro */}
      <QashCard style={styles.card}>
        <Text style={styles.cardTitle}>Apariencia de Qash</Text>
        <Text style={styles.switchHint}>
          Cambia entre tema claro y oscuro cuando quieras desde aquí o desde Inicio
        </Text>
        <View style={styles.rowGap}>
          {([
            ['claro', 'Tema Claro', 'sunny-outline'],
            ['oscuro', 'Tema Oscuro', 'moon-outline'],
          ] as Array<[ThemeMode, string, keyof typeof Ionicons.glyphMap]>).map(
            ([mode, label, icon]) => {
              const active = activeTheme === mode;
              return (
                <Pressable
                  key={mode}
                  onPress={() => updateProfile({ tema: mode })}
                  style={[styles.themeCardBtn, active && styles.themeCardBtnActive]}
                  testID={`profile-theme-${mode}`}
                >
                  <Ionicons
                    name={icon}
                    size={18}
                    color={active ? colors.primary : colors.textSecondary}
                  />
                  <Text style={[styles.chipText, active && styles.chipTextActive]}>
                    {label}
                  </Text>
                </Pressable>
              );
            },
          )}
        </View>
      </QashCard>

      {/* Datos personales y Cambio de correo estando logueado */}
      <QashCard style={styles.card}>
        <Text style={styles.cardTitle}>Datos Personales y Correo</Text>
        <Text style={styles.label}>Nombre completo</Text>
        <TextInput
          value={nombre}
          onChangeText={(val) => {
            setNombre(val);
            if (profileError) setProfileError(null);
          }}
          maxLength={80}
          style={styles.input}
          placeholderTextColor={colors.textMuted}
          testID="profile-name-input"
        />

        <Text style={styles.label}>Moneda principal</Text>
        <View style={styles.rowGap}>
          {([
            ['COP', 'COP ($ Pesos)'],
            ['USD', 'USD (US$ Dólares)'],
            ['EUR', 'EUR (€ Euros)'],
          ] as Array<[CurrencyCode, string]>).map(([curr, label]) => {
            const active = profile.moneda === curr;
            return (
              <Pressable
                key={curr}
                onPress={() => {
                  updateProfile({ moneda: curr });
                  setCurrencyNotice(
                    `Moneda mostrada cambiada a ${curr}. Tus montos existentes mantienen su mismo número y no se convierten por tasa de cambio.`,
                  );
                }}
                style={[styles.chip, active && styles.chipActive]}
              >
                <Text style={[styles.chipText, active && styles.chipTextActive]}>{label}</Text>
              </Pressable>
            );
          })}
        </View>
        {currencyNotice && <Text style={styles.infoText}>{currencyNotice}</Text>}

        {profileError && <Text style={styles.errorText}>{profileError}</Text>}
        {savedMsg && <Text style={styles.successText}>{savedMsg}</Text>}
        <PrimaryButton label="Guardar Nombre" onPress={handleSaveProfile} testID="profile-save-btn" />

        <View style={styles.subDivider} />

        <Text style={styles.switchTitle}>Cambiar correo electrónico (sesión activa)</Text>
        <Text style={styles.switchHint}>
          Actualiza el correo con el que inicias sesión y recuperas tu clave (@gmail.com,
          @outlook.com, @icloud.com, @sena.edu.co, etc.).
        </Text>
        <TextInput
          value={nextEmail}
          onChangeText={(val) => {
            setNextEmail(val);
            if (emailError) setEmailError(null);
          }}
          maxLength={120}
          style={styles.input}
          placeholder="tunuevo@gmail.com"
          placeholderTextColor={colors.textMuted}
          keyboardType="email-address"
          autoCapitalize="none"
          testID="profile-email-input"
        />
        {(hasPinConfigured || profile.pin_habilitado) && (
          <View style={styles.passwordInputRow}>
            <TextInput
              value={emailCurrentSecret}
              onChangeText={(val) => {
                setEmailCurrentSecret(val);
                if (emailError) setEmailError(null);
              }}
              placeholder="Confirma tu PIN o contraseña actual"
              placeholderTextColor={colors.textMuted}
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="off"
              spellCheck={false}
              secureTextEntry={!showEmailSecret}
              maxLength={64}
              style={[styles.input, { flex: 1 }]}
              testID="profile-email-secret-input"
            />
            <Pressable
              onPress={() => setShowEmailSecret((s) => !s)}
              style={styles.eyeIconBtn}
              accessibilityLabel="Mostrar u ocultar clave actual"
            >
              <Ionicons
                name={showEmailSecret ? 'eye-off-outline' : 'eye-outline'}
                size={20}
                color={colors.textSecondary}
              />
            </Pressable>
          </View>
        )}
        {emailError && <Text style={styles.errorText}>{emailError}</Text>}
        {emailSuccess && <Text style={styles.successText}>{emailSuccess}</Text>}
        <PrimaryButton
          label={emailBusy ? 'Actualizando correo...' : 'Actualizar correo'}
          variant="secondary"
          onPress={() => {
            void handleUpdateEmail();
          }}
          disabled={emailBusy}
          testID="profile-change-email-btn"
        />
      </QashCard>

      {/* Seguridad: PIN con confirmación vs Contraseña segura + Biometría verificada + Llave recuperación */}
      <QashCard style={styles.card}>
        <Text style={styles.cardTitle}>Seguridad, Clave Única y Biometría</Text>

        <View style={styles.switchRow}>
          <View style={{ flex: 1 }}>
            <Text style={styles.switchTitle}>Bloqueo local con PIN o Contraseña</Text>
            <Text style={styles.switchHint}>
              Tu clave se cifra localmente en el dispositivo para proteger tus finanzas
            </Text>
          </View>
          <Switch
            value={profile.pin_habilitado}
            onValueChange={handleTogglePinSwitch}
            trackColor={{ false: colors.surfaceMuted, true: colors.primary }}
            testID="pin-enable-switch"
          />
        </View>

        <View style={styles.pinBox}>
          {hasPinConfigured && (
            <>
              <Text style={styles.label}>
                PIN o contraseña actual (requerido para cambiar, desactivar o regenerar llave)
              </Text>
              <View style={styles.passwordInputRow}>
                <TextInput
                  value={currentPinInput}
                  onChangeText={(val) => {
                    setCurrentPinInput(val);
                    if (pinError) setPinError(null);
                  }}
                  placeholder="Ingresa tu PIN o contraseña actual"
                  placeholderTextColor={colors.textMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  autoComplete="off"
                  spellCheck={false}
                  secureTextEntry={!showCurrentPin}
                  maxLength={64}
                  style={[styles.input, { flex: 1 }]}
                  testID="profile-current-pin-input"
                />
                <Pressable
                  onPress={() => setShowCurrentPin((s) => !s)}
                  style={styles.eyeIconBtn}
                  accessibilityLabel="Mostrar u ocultar clave actual"
                >
                  <Ionicons
                    name={showCurrentPin ? 'eye-off-outline' : 'eye-outline'}
                    size={20}
                    color={colors.textSecondary}
                  />
                </Pressable>
              </View>
            </>
          )}

          <Text style={styles.label}>Método a configurar</Text>
          <View style={styles.rowGap}>
            {([
              ['pin', 'PIN (4-6 dígitos)'],
              ['password', 'Contraseña Segura'],
            ] as Array<[AccessMethod, string]>).map(([m, label]) => {
              const active = securityMethod === m;
              return (
                <Pressable
                  key={m}
                  onPress={() => {
                    setSecurityMethod(m);
                    if (m === 'pin') {
                      setNewPinInput((prev) => prev.replace(/\D/g, '').slice(0, 6));
                      setConfirmPinInput((prev) => prev.replace(/\D/g, '').slice(0, 6));
                    }
                    setPinError(null);
                  }}
                  style={[styles.chip, active && styles.chipActive]}
                  testID={`profile-method-${m}`}
                >
                  <Text style={[styles.chipText, active && styles.chipTextActive]}>{label}</Text>
                </Pressable>
              );
            })}
          </View>

          <Text style={styles.label}>
            {securityMethod === 'pin'
              ? 'Nuevo PIN numérico (4-6 dígitos)'
              : 'Nueva contraseña segura (letras, números y símbolo único)'}
          </Text>
          <View style={styles.passwordInputRow}>
            <TextInput
              value={newPinInput}
              onChangeText={(val) => {
                setNewPinInput(securityMethod === 'pin' ? val.replace(/\D/g, '').slice(0, 6) : val);
                if (pinError) setPinError(null);
              }}
              placeholder={securityMethod === 'pin' ? 'Ej. 5839' : 'Ej. Nube#Verde94!'}
              placeholderTextColor={colors.textMuted}
              keyboardType={securityMethod === 'pin' ? 'numeric' : 'default'}
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="off"
              spellCheck={false}
              secureTextEntry={!showNewPin}
              maxLength={securityMethod === 'pin' ? 6 : 64}
              style={[styles.input, { flex: 1 }]}
              testID="profile-pin-input"
            />
            <Pressable
              onPress={() => setShowNewPin((s) => !s)}
              style={styles.eyeIconBtn}
              accessibilityLabel="Mostrar u ocultar nueva clave"
            >
              <Ionicons
                name={showNewPin ? 'eye-off-outline' : 'eye-outline'}
                size={20}
                color={colors.textSecondary}
              />
            </Pressable>
          </View>

          {securityMethod === 'password' && <PasswordStrengthMeter password={newPinInput} />}

          <Text style={styles.label}>
            {securityMethod === 'pin' ? 'Confirmar nuevo PIN' : 'Confirmar nueva contraseña'}
          </Text>
          <View style={styles.passwordInputRow}>
            <TextInput
              value={confirmPinInput}
              onChangeText={(val) => {
                setConfirmPinInput(
                  securityMethod === 'pin' ? val.replace(/\D/g, '').slice(0, 6) : val,
                );
                if (pinError) setPinError(null);
              }}
              placeholder={
                securityMethod === 'pin'
                  ? 'Vuelve a escribir tu PIN'
                  : 'Vuelve a escribir tu contraseña'
              }
              placeholderTextColor={colors.textMuted}
              keyboardType={securityMethod === 'pin' ? 'numeric' : 'default'}
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="off"
              spellCheck={false}
              secureTextEntry={!showConfirmNewPin}
              maxLength={securityMethod === 'pin' ? 6 : 64}
              style={[styles.input, { flex: 1 }]}
              testID="profile-pin-confirm-input"
            />
            <Pressable
              onPress={() => setShowConfirmNewPin((s) => !s)}
              style={styles.eyeIconBtn}
              accessibilityLabel="Mostrar u ocultar confirmación de nueva clave"
              testID="profile-pin-confirm-eye-btn"
            >
              <Ionicons
                name={showConfirmNewPin ? 'eye-off-outline' : 'eye-outline'}
                size={20}
                color={colors.textSecondary}
              />
            </Pressable>
          </View>

          <View style={styles.rowGap}>
            {hasPinConfigured && (
              <PrimaryButton
                label={securityMethod === 'pin' ? 'Actualizar PIN' : 'Actualizar Contraseña'}
                variant="secondary"
                onPress={handleUpdatePinOnly}
                style={{ flex: 1 }}
                testID="profile-change-pin-btn"
              />
            )}
            {profile.pin_habilitado && (
              <PrimaryButton
                label="Probar bloqueo"
                variant="secondary"
                onPress={onLockNow}
                testID="profile-lock-now-btn"
              />
            )}
          </View>
          {pinError && <Text style={styles.errorText}>{pinError}</Text>}
          {pinSuccess && <Text style={styles.successText}>{pinSuccess}</Text>}

          <View style={styles.subDivider} />

          <Text style={styles.switchTitle}>Llave de recuperación personal</Text>
          <Text style={styles.switchHint}>
            Qash no envía correos ni usa servidores: guarda esta llave única para recuperar acceso
            si olvidas tu clave.
          </Text>
          <PrimaryButton
            label="Generar nueva Llave de Recuperación"
            variant="secondary"
            onPress={() => {
              void handleRegenerateRecovery();
            }}
            testID="profile-regen-recovery-btn"
          />
          {recoveryError && <Text style={styles.errorText}>{recoveryError}</Text>}
          {revealedRecoveryKey && (
            <View style={styles.recoveryBanner}>
              <Text style={styles.recoveryLabel}>Guarda esta nueva llave (uso único):</Text>
              <Text style={styles.recoveryValue} selectable testID="profile-generated-recovery-key">
                {hideRecoveryValue ? '••••-••••-••••-••••-••••' : revealedRecoveryKey}
              </Text>
              <View style={styles.rowGap}>
                <Pressable
                  onPress={() => {
                    void handleCopyText(revealedRecoveryKey, setCopiedRecoveryNotice);
                  }}
                  style={styles.miniActionBtn}
                >
                  <Ionicons name="copy-outline" size={14} color={colors.primary} />
                  <Text style={styles.miniActionText}>Copiar llave</Text>
                </Pressable>
                <Pressable
                  onPress={() => setHideRecoveryValue((v) => !v)}
                  style={styles.miniActionBtn}
                >
                  <Text style={styles.miniActionText}>
                    {hideRecoveryValue ? 'Mostrar' : 'Ocultar'}
                  </Text>
                </Pressable>
              </View>
              {copiedRecoveryNotice && <Text style={styles.successText}>{copiedRecoveryNotice}</Text>}
            </View>
          )}
        </View>

        <View style={styles.switchRow}>
          <View style={{ flex: 1 }}>
            <Text style={styles.switchTitle}>Desbloqueo con Huella o Rostro</Text>
            <Text style={styles.switchHint}>
              Al activar solicita confirmación real del sensor biométrico del teléfono
            </Text>
          </View>
          <Switch
            value={profile.biometria_habilitada}
            onValueChange={handleToggleBiometrics}
            disabled={biometricBusy}
            trackColor={{ false: colors.surfaceMuted, true: colors.primary }}
            testID="biometric-enable-switch"
          />
        </View>
        {biometricStatus && <Text style={styles.infoText}>{biometricStatus}</Text>}

        <View style={styles.switchRow}>
          <View style={{ flex: 1 }}>
            <Text style={styles.switchTitle}>Captura de alertas bancarias</Text>
            <Text style={styles.switchHint}>
              {hasNativeBankListener
                ? 'Detecta movimientos de Nequi, Daviplata o Bancolombia gratis en tu dispositivo'
                : Platform.OS === 'web'
                  ? 'Disponible solo en la edición Android con lector bancario'
                  : 'Edición segura sin lectura de notificaciones para evitar bloqueos de Play Protect. Usa el botón + para registrar en segundos.'}
            </Text>
          </View>
          {hasNativeBankListener ? (
            <Switch
              value={profile.notificaciones_habilitadas}
              onValueChange={(val) => updateProfile({ notificaciones_habilitadas: val })}
              trackColor={{ false: colors.surfaceMuted, true: colors.primary }}
              testID="notifications-enable-switch"
            />
          ) : (
            <StatusBadge label="No incluida" tone="neutral" />
          )}
        </View>
      </QashCard>

      {/* Categorias personalizadas */}
      <QashCard style={styles.card}>
        <Text style={styles.cardTitle}>Categorías ({categories.length})</Text>
        <View style={styles.rowGap}>
          {(['gasto', 'ingreso'] as TransactionType[]).map((t) => (
            <Pressable
              key={t}
              onPress={() => setCatType(t)}
              style={[styles.chip, catType === t && styles.chipActive]}
            >
              <Text style={[styles.chipText, catType === t && styles.chipTextActive]}>
                {t === 'gasto' ? 'Gasto' : 'Ingreso'}
              </Text>
            </Pressable>
          ))}
        </View>

        <View style={styles.rowGap}>
          {COLOR_SWATCHES.map((hex) => (
            <Pressable
              key={hex}
              onPress={() => setCatColor(hex)}
              style={[
                styles.swatch,
                { backgroundColor: hex },
                catColor === hex && styles.swatchActive,
              ]}
            />
          ))}
        </View>

        <View style={styles.rowGap}>
          <TextInput
            value={catName}
            onChangeText={setCatName}
            placeholder="Nueva categoría (ej. Mascota)"
            placeholderTextColor={colors.textMuted}
            maxLength={40}
            style={[styles.input, { flex: 1 }]}
            testID="category-name-input"
          />
          <PrimaryButton label="Agregar" onPress={handleAddCategory} testID="category-add-btn" />
        </View>
        {catError && <Text style={styles.errorText}>{catError}</Text>}

        <View style={styles.catList}>
          {categories.map((cat) => (
            <View key={cat.id} style={styles.catItem}>
              <View style={[styles.dot, { backgroundColor: cat.color }]} />
              <Text style={styles.catName}>{cat.nombre}</Text>
              <StatusBadge label={cat.tipo} tone={cat.tipo === 'ingreso' ? 'success' : 'neutral'} />
              <Pressable
                onPress={() => {
                  setEditCategoryTarget({ id: cat.id, nombre: cat.nombre, color: cat.color });
                  setEditCatName(cat.nombre);
                  setEditCatColor(cat.color);
                }}
                accessibilityLabel={`Editar categoría ${cat.nombre}`}
                testID={`category-edit-${cat.id}`}
              >
                <Ionicons name="create-outline" size={17} color={colors.primary} />
              </Pressable>
              <Pressable
                onPress={() => setDeleteCategoryTarget({ id: cat.id, nombre: cat.nombre })}
                testID={`category-delete-${cat.id}`}
              >
                <Ionicons name="close-outline" size={18} color={colors.textMuted} />
              </Pressable>
            </View>
          ))}
        </View>
      </QashCard>

      {/* Respaldo local y Exportación PDF con filtro de período */}
      <QashCard style={styles.card}>
        <Text style={styles.cardTitle}>Respaldo y Reporte PDF Local</Text>
        <Text style={styles.switchHint}>
          Genera un PDF listado con el logo de Qash, período elegido, datos de creadores y licencia
          libre de uso, o respalda en JSON / CSV.
        </Text>

        <Text style={styles.label}>¿Qué período quieres incluir en el PDF?</Text>
        <View style={styles.rowGap}>
          {EXPORT_PERIODS.map((p) => {
            const active = exportPeriod === p.key;
            return (
              <Pressable
                key={p.key}
                onPress={() => setExportPeriod(p.key)}
                style={[styles.chip, active && styles.chipActive]}
                testID={`export-period-${p.key}`}
              >
                <Text style={[styles.chipText, active && styles.chipTextActive]}>{p.label}</Text>
              </Pressable>
            );
          })}
        </View>
        <Text style={styles.infoText}>
          Incluye: {filteredExportCounts.transactions.length}{' '}
          {filteredExportCounts.transactions.length === 1 ? 'movimiento' : 'movimientos'} ·{' '}
          {filteredExportCounts.loans.length}{' '}
          {filteredExportCounts.loans.length === 1 ? 'préstamo' : 'préstamos'} ·{' '}
          {filteredExportCounts.savingsGoals.length}{' '}
          {filteredExportCounts.savingsGoals.length === 1 ? 'meta' : 'metas'}
        </Text>

        <PrimaryButton
          label="Exportar Reporte en PDF (Lista)"
          onPress={() => {
            void handleExport('pdf');
          }}
          testID="export-pdf-btn"
        />

        <View style={styles.rowGap}>
          <PrimaryButton
            label="Exportar JSON"
            variant="secondary"
            onPress={() => {
              void handleExport('json');
            }}
            style={{ flex: 1 }}
            testID="export-json-btn"
          />
          <PrimaryButton
            label="Exportar CSV"
            variant="secondary"
            onPress={() => {
              void handleExport('csv');
            }}
            style={{ flex: 1 }}
            testID="export-csv-btn"
          />
        </View>
        {exportError && <Text style={styles.errorText}>{exportError}</Text>}

        <View style={styles.destructiveBtnsWrap}>
          {isDemoAccount && (
            <PrimaryButton
              label="Restaurar demo"
              variant="danger"
              onPress={() => {
                setResetPinInput('');
                setResetError(null);
                setResetModalOpen(true);
              }}
              style={styles.destructiveBtnItem}
              testID="profile-reset-demo-btn"
            />
          )}
          <PrimaryButton
            label="Eliminar cuenta"
            variant="danger"
            onPress={() => {
              setDeleteSecretInput('');
              setDeleteAccountError(null);
              setDeleteAccountOpen(true);
            }}
            style={styles.destructiveBtnItem}
            testID="profile-delete-account-btn"
          />
        </View>
      </QashCard>

      {/* Modales confirmatorios */}
      <Modal
        visible={Boolean(editCategoryTarget)}
        animationType="fade"
        transparent
        accessibilityViewIsModal
        onRequestClose={() => setEditCategoryTarget(null)}
      >
        <View style={styles.backdrop}>
          <View style={styles.dialog} accessibilityViewIsModal>
            <Text style={styles.cardTitle}>Editar categoría</Text>
            <TextInput
              value={editCatName}
              onChangeText={setEditCatName}
              placeholder="Nombre de categoría"
              placeholderTextColor={colors.textMuted}
              maxLength={40}
              style={styles.input}
              testID="category-edit-name-input"
            />
            <View style={styles.rowGap}>
              {COLOR_SWATCHES.map((hex) => (
                <Pressable
                  key={hex}
                  onPress={() => setEditCatColor(hex)}
                  style={[
                    styles.swatch,
                    { backgroundColor: hex },
                    editCatColor === hex && styles.swatchActive,
                  ]}
                />
              ))}
            </View>
            <View style={styles.rowGap}>
              <PrimaryButton
                label="Cancelar"
                variant="secondary"
                onPress={() => setEditCategoryTarget(null)}
                style={{ flex: 1 }}
              />
              <PrimaryButton
                label="Guardar"
                onPress={() => {
                  if (!editCategoryTarget) return;
                  const res = updateCategory(editCategoryTarget.id, {
                    nombre: editCatName,
                    color: editCatColor,
                  });
                  if (!res.ok) {
                    setCatError(res.error ?? 'No se pudo actualizar la categoría.');
                  }
                  setEditCategoryTarget(null);
                }}
                style={{ flex: 1 }}
                testID="category-edit-confirm-btn"
              />
            </View>
          </View>
        </View>
      </Modal>
      <Modal
        visible={Boolean(deleteCategoryTarget)}
        animationType="fade"
        transparent
        onRequestClose={() => setDeleteCategoryTarget(null)}
      >
        <View style={styles.backdrop}>
          <View style={styles.dialog}>
            <Text style={styles.cardTitle}>
              ¿Eliminar la categoría &ldquo;{deleteCategoryTarget?.nombre}&rdquo;?
            </Text>
            <Text style={styles.switchHint}>
              Si tiene transacciones registradas, pasarán automáticamente a otra categoría del mismo
              tipo.
            </Text>
            <View style={styles.rowGap}>
              <PrimaryButton
                label="Cancelar"
                variant="secondary"
                onPress={() => setDeleteCategoryTarget(null)}
                style={{ flex: 1 }}
              />
              <PrimaryButton
                label="Eliminar"
                variant="danger"
                onPress={confirmDeleteCategory}
                style={{ flex: 1 }}
                testID="category-delete-confirm-btn"
              />
            </View>
          </View>
        </View>
      </Modal>

      <Modal
        visible={Boolean(exportPreview)}
        animationType="fade"
        transparent
        onRequestClose={() => setExportPreview(null)}
      >
        <View style={styles.backdrop}>
          <View style={styles.dialog} testID="export-preview-modal">
            <View style={styles.exportHeaderBar}>
              {exportPreview?.isPdf ? (
                <View style={[styles.pdfModalBrandRow, { flex: 1 }]}>
                  <Image
                    source={require('../../assets/logos/qash-icon.png')}
                    style={styles.pdfBrandLogo}
                    resizeMode="contain"
                  />
                  <View style={{ flex: 1 }}>
                    <Text style={styles.cardTitle}>{exportPreview.title}</Text>
                    <Text style={styles.switchHint}>
                      Reporte generado localmente · Software de libre uso
                    </Text>
                  </View>
                </View>
              ) : (
                <View style={{ flex: 1 }}>
                  <Text style={styles.cardTitle}>{exportPreview?.title}</Text>
                  <Text style={styles.switchHint}>Archivo preparado en tu dispositivo</Text>
                </View>
              )}
              <Pressable onPress={() => setExportPreview(null)} accessibilityLabel="Cerrar vista previa">
                <Ionicons name="close" size={22} color={colors.textSecondary} />
              </Pressable>
            </View>
            <ScrollView style={styles.codeBox}>
              <Text style={styles.codeText}>{exportPreview?.content}</Text>
            </ScrollView>
            {exportCopiedMsg && <Text style={styles.successText}>{exportCopiedMsg}</Text>}
            <View style={styles.rowGap}>
              <PrimaryButton
                label="Copiar contenido"
                variant="secondary"
                onPress={() => {
                  if (exportPreview?.content) {
                    void handleCopyText(exportPreview.content, setExportCopiedMsg);
                  }
                }}
                style={{ flex: 1 }}
              />
              <PrimaryButton
                label="Cerrar"
                onPress={() => setExportPreview(null)}
                style={{ flex: 1 }}
              />
            </View>
          </View>
        </View>
      </Modal>

      <Modal
        visible={resetModalOpen}
        animationType="fade"
        transparent
        onRequestClose={() => setResetModalOpen(false)}
      >
        <View style={styles.backdrop}>
          <View style={styles.dialog}>
            <Text style={styles.cardTitle}>¿Restaurar datos demo?</Text>
            <Text style={styles.switchHint}>
              Se perderán tus movimientos, préstamos, metas y clave actuales de esta sesión y se
              restaurarán los datos de demostración.
            </Text>
            {(hasPinConfigured || profile.pin_habilitado) && (
              <>
                <Text style={styles.label}>Confirma tu PIN o contraseña actual para restaurar</Text>
                <TextInput
                  value={resetPinInput}
                  onChangeText={(val) => {
                    setResetPinInput(val);
                    if (resetError) setResetError(null);
                  }}
                  placeholder="Ingresa tu PIN o contraseña actual"
                  placeholderTextColor={colors.textMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  autoComplete="off"
                  spellCheck={false}
                  secureTextEntry
                  maxLength={64}
                  style={styles.input}
                  testID="profile-reset-pin-input"
                />
              </>
            )}
            {resetError && <Text style={styles.errorText}>{resetError}</Text>}
            <View style={styles.rowGap}>
              <PrimaryButton
                label="Cancelar"
                variant="secondary"
                onPress={() => {
                  setResetPinInput('');
                  setResetError(null);
                  setResetModalOpen(false);
                }}
                style={{ flex: 1 }}
              />
              <PrimaryButton
                label="Confirmar restauración"
                variant="danger"
                onPress={async () => {
                  if (pinBusy) return;
                  setPinBusy(true);
                  try {
                    if (hasPinConfigured || profile.pin_habilitado) {
                      const ok = await verifyCurrentPinWithLockout(resetPinInput, setResetError);
                      if (!ok) return;
                    }
                    resetDemoData();
                    if (!mountedRef.current) return;
                    setHasPinConfigured(false);
                    setCurrentPinInput('');
                    setNewPinInput('');
                    setConfirmPinInput('');
                    setResetPinInput('');
                    setResetError(null);
                    setPinError(null);
                    setPinSuccess(null);
                    setResetModalOpen(false);
                  } finally {
                    if (mountedRef.current) {
                      setPinBusy(false);
                    }
                  }
                }}
                style={{ flex: 1 }}
                testID="profile-reset-confirm-btn"
              />
            </View>
          </View>
        </View>
      </Modal>

      <Modal
        visible={deleteAccountOpen}
        animationType="fade"
        transparent
        onRequestClose={() => setDeleteAccountOpen(false)}
      >
        <View style={styles.backdrop}>
          <View style={styles.dialog}>
            <Text style={styles.cardTitle}>¿Eliminar tu cuenta local?</Text>
            <Text style={styles.switchHint}>
              Esta acción borrará permanentemente tus registros, metas y clave de este dispositivo.
            </Text>
            {(hasPinConfigured || profile.pin_habilitado) && (
              <>
                <Text style={styles.label}>Confirma tu PIN o contraseña actual</Text>
                <TextInput
                  value={deleteSecretInput}
                  onChangeText={(val) => {
                    setDeleteSecretInput(val);
                    if (deleteAccountError) setDeleteAccountError(null);
                  }}
                  placeholder="PIN o contraseña actual"
                  placeholderTextColor={colors.textMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  autoComplete="off"
                  spellCheck={false}
                  secureTextEntry
                  maxLength={64}
                  style={styles.input}
                  testID="delete-account-pin-input"
                />
              </>
            )}
            {deleteAccountError && <Text style={styles.errorText}>{deleteAccountError}</Text>}
            <View style={styles.rowGap}>
              <PrimaryButton
                label="Cancelar"
                variant="secondary"
                onPress={() => {
                  setDeleteSecretInput('');
                  setDeleteAccountError(null);
                  setDeleteAccountOpen(false);
                }}
                style={{ flex: 1 }}
              />
              <PrimaryButton
                label="Eliminar cuenta"
                variant="danger"
                onPress={async () => {
                  if (pinBusy) return;
                  setPinBusy(true);
                  try {
                    const res = await deleteAccount(
                      profile.id,
                      hasPinConfigured || profile.pin_habilitado ? deleteSecretInput : undefined,
                    );
                    if (!mountedRef.current) return;
                    if (!res.ok) {
                      setDeleteAccountError(res.error ?? 'No se pudo eliminar la cuenta.');
                      return;
                    }
                    setDeleteAccountOpen(false);
                  } finally {
                    if (mountedRef.current) setPinBusy(false);
                  }
                }}
                style={{ flex: 1 }}
                testID="confirm-delete-account-btn"
              />
            </View>
          </View>
        </View>
      </Modal>
    </ScrollView>
  );
};

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: colors.background,
    },
    content: {
      padding: spacing.lg,
      paddingBottom: spacing.xxxl,
      gap: spacing.md,
    },
    title: {
      ...typography.h1,
      color: colors.textPrimary,
    },
    subtitle: {
      ...typography.caption,
      color: colors.textSecondary,
    },
    card: {
      gap: spacing.md,
    },
    cardTitle: {
      ...typography.h2,
      color: colors.textPrimary,
    },
    label: {
      ...typography.caption,
      color: colors.textSecondary,
    },
    input: {
      backgroundColor: colors.background,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: radii.md,
      padding: spacing.md,
      color: colors.textPrimary,
      ...typography.body,
    },
    passwordInputRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs,
    },
    eyeIconBtn: {
      width: 42,
      height: 42,
      borderRadius: radii.md,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface,
      alignItems: 'center',
      justifyContent: 'center',
    },
    miniActionBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      paddingHorizontal: spacing.sm,
      paddingVertical: 5,
      borderRadius: radii.pill,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
    },
    miniActionText: {
      ...typography.micro,
      color: colors.textPrimary,
      fontWeight: '600',
    },
    exportHeaderBar: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: spacing.sm,
    },
    rowGap: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      flexWrap: 'wrap',
    },
    destructiveBtnsWrap: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: spacing.sm,
    },
    destructiveBtnItem: {
      flex: 1,
      minWidth: 145,
    },
    subDivider: {
      height: 1,
      backgroundColor: colors.borderSoft,
      marginVertical: spacing.xs,
    },
    avatarGrid: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: spacing.xs,
    },
    avatarIconBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
      borderRadius: radii.md,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.background,
    },
    avatarIconBtnActive: {
      backgroundColor: colors.primarySoft,
      borderColor: colors.primary,
    },
    avatarIconLabel: {
      ...typography.micro,
      color: colors.textSecondary,
    },
    themeCardBtn: {
      flex: 1,
      minWidth: 130,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: spacing.sm,
      paddingVertical: spacing.md,
      paddingHorizontal: spacing.lg,
      borderRadius: radii.md,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.background,
    },
    themeCardBtnActive: {
      backgroundColor: colors.primarySoft,
      borderColor: colors.primary,
    },
    chip: {
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.sm,
      borderRadius: radii.pill,
      borderWidth: 1,
      borderColor: colors.border,
    },
    chipActive: {
      backgroundColor: colors.primarySoft,
      borderColor: colors.primary,
    },
    chipText: {
      ...typography.caption,
      color: colors.textSecondary,
    },
    chipTextActive: {
      color: colors.primary,
      fontWeight: '700',
    },
    successText: {
      ...typography.caption,
      color: colors.income,
    },
    errorText: {
      ...typography.caption,
      color: colors.expense,
    },
    infoText: {
      ...typography.caption,
      color: colors.accent,
    },
    switchRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.md,
    },
    switchTitle: {
      ...typography.h3,
      color: colors.textPrimary,
    },
    switchHint: {
      ...typography.caption,
      color: colors.textSecondary,
    },
    pinBox: {
      gap: spacing.xs,
      backgroundColor: colors.background,
      padding: spacing.md,
      borderRadius: radii.md,
    },
    recoveryBanner: {
      marginTop: spacing.xs,
      padding: spacing.md,
      borderRadius: radii.md,
      backgroundColor: colors.primarySoft,
      borderWidth: 1,
      borderColor: colors.primary,
      gap: 4,
    },
    recoveryLabel: {
      ...typography.micro,
      color: colors.textSecondary,
    },
    recoveryValue: {
      ...typography.h2,
      color: colors.primary,
      letterSpacing: 1.2,
    },
    swatch: {
      width: 24,
      height: 24,
      borderRadius: 12,
    },
    swatchActive: {
      borderWidth: 2,
      borderColor: colors.textPrimary,
    },
    catList: {
      gap: spacing.sm,
    },
    catItem: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      paddingVertical: spacing.xs,
    },
    dot: {
      width: 10,
      height: 10,
      borderRadius: 5,
    },
    catName: {
      ...typography.body,
      color: colors.textPrimary,
      flex: 1,
    },
    backdrop: {
      flex: 1,
      backgroundColor: colors.backdrop,
      justifyContent: 'center',
      padding: spacing.lg,
    },
    dialog: {
      backgroundColor: colors.surface,
      borderRadius: radii.xl,
      padding: spacing.lg,
      gap: spacing.md,
      maxHeight: '80%',
      width: '100%',
      maxWidth: 540,
      alignSelf: 'center',
    },
    pdfModalBrandRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.md,
    },
    pdfBrandLogo: {
      width: 36,
      height: 36,
      borderRadius: 10,
    },
    codeBox: {
      backgroundColor: colors.background,
      padding: spacing.md,
      borderRadius: radii.md,
      maxHeight: 280,
    },
    codeText: {
      color: colors.textSecondary,
      fontSize: 12,
      fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    },
  });
