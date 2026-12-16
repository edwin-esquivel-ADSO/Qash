import { Ionicons } from '@expo/vector-icons';
import { File, Paths } from 'expo-file-system';
import * as LocalAuthentication from 'expo-local-authentication';
import * as Sharing from 'expo-sharing';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { PrimaryButton } from '../../components/PrimaryButton';
import { QashCard } from '../../components/QashCard';
import { StatusBadge } from '../../components/StatusBadge';
import { useQash } from '../../context/QashProvider';
import { radii, spacing, typography, type ThemeColors } from '../../styles/theme';
import { useAppTheme } from '../../styles/useAppTheme';
import type { CurrencyCode, ThemeMode, TransactionType } from '../../types/models';
import { isValidEmail } from '../../utils/formatters';
import {
  clearPinLockoutState,
  clearStoredPinHash,
  hasStoredPinHash,
  loadPinLockoutState,
  MAX_PIN_ATTEMPTS_BEFORE_LOCK,
  recordPinFailureAttempt,
  savePinHash,
  validateAccessSecret,
  verifyStoredPin,
} from '../../utils/pinSecurity';

interface ProfileScreenProps {
  onLockNow: () => void;
  onPinConfigured?: () => void;
}

const COLOR_SWATCHES = ['#059669', '#0284C7', '#F97316', '#7C3AED', '#EC4899', '#E11D48'];

export const ProfileScreen: React.FC<ProfileScreenProps> = ({ onLockNow, onPinConfigured }) => {
  const {
    profile,
    accounts,
    categories,
    updateProfile,
    addCategory,
    deleteCategory,
    exportAsJson,
    exportAsCsv,
    resetDemoData,
    signOutAccount,
  } = useQash();
  const { colors } = useAppTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const [nombre, setNombre] = useState(profile.nombre);
  const [email, setEmail] = useState(profile.email);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);

  const [currentPinInput, setCurrentPinInput] = useState('');
  const [newPinInput, setNewPinInput] = useState('');
  const [hasPinConfigured, setHasPinConfigured] = useState(profile.pin_habilitado);
  const [pinError, setPinError] = useState<string | null>(null);
  const [pinSuccess, setPinSuccess] = useState<string | null>(null);
  const [pinBusy, setPinBusy] = useState(false);

  const [catName, setCatName] = useState('');
  const [catType, setCatType] = useState<TransactionType>('gasto');
  const [catColor, setCatColor] = useState(COLOR_SWATCHES[0]);
  const [catError, setCatError] = useState<string | null>(null);

  const [exportPreview, setExportPreview] = useState<{ title: string; content: string } | null>(
    null,
  );
  const [exportError, setExportError] = useState<string | null>(null);
  const [biometricStatus, setBiometricStatus] = useState<string | null>(null);
  const [resetModalOpen, setResetModalOpen] = useState(false);
  const [resetPinInput, setResetPinInput] = useState('');
  const [resetError, setResetError] = useState<string | null>(null);
  const [deleteCategoryTarget, setDeleteCategoryTarget] = useState<{
    id: string;
    nombre: string;
  } | null>(null);

  // Sincroniza inputs cuando cambia el perfil (p.ej. tras restaurar datos demo o hidratar)
  useEffect(() => {
    setNombre(profile.nombre);
    setEmail(profile.email);
  }, [profile.nombre, profile.email]);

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

  const handleSaveProfile = () => {
    const cleanName = nombre.trim();
    const cleanEmail = email.trim();
    if (!cleanName) {
      setProfileError('El nombre no puede estar vacío.');
      return;
    }
    if (!isValidEmail(cleanEmail)) {
      setProfileError('Ingresa un correo electrónico válido (ej. usuario@dominio.com).');
      return;
    }

    setProfileError(null);
    updateProfile({
      nombre: cleanName,
      email: cleanEmail,
    });
    setSavedMsg('Datos del perfil guardados localmente.');
    setTimeout(() => setSavedMsg(null), 2500);
  };

  const verifyCurrentPinWithLockout = async (
    candidate: string,
    onError: (msg: string) => void,
  ): Promise<boolean> => {
    if (!candidate.trim()) {
      onError('Debes ingresar tu PIN actual para continuar.');
      return false;
    }
    try {
      const lockState = await loadPinLockoutState(profile.id);
      const now = Date.now();
      if (lockState.lockedUntil > now) {
        const secs = Math.ceil((lockState.lockedUntil - now) / 1000);
        onError(`Demasiados intentos de PIN. Espera ${secs}s para intentar de nuevo.`);
        return false;
      }

      const ok = await verifyStoredPin(candidate.trim(), profile.id);
      if (!ok) {
        const failure = await recordPinFailureAttempt(profile.id);
        if (failure.lockedUntil > Date.now()) {
          onError(
            `PIN actual incorrecto (${failure.failedAttempts}). Bloqueado temporalmente por ${failure.lockDurationSeconds}s.`,
          );
        } else {
          onError(
            `PIN actual incorrecto (${failure.failedAttempts}/${MAX_PIN_ATTEMPTS_BEFORE_LOCK}).`,
          );
        }
        return false;
      }
      await clearPinLockoutState(profile.id);
      return true;
    } catch {
      onError('No se pudo validar el PIN en el almacenamiento seguro del dispositivo.');
      return false;
    }
  };

  const handleTogglePinSwitch = async (enable: boolean) => {
    if (pinBusy) return;
    setPinBusy(true);
    setPinError(null);
    setPinSuccess(null);

    try {
      if (enable) {
        const validation = validateAccessSecret(newPinInput);
        if (!validation.valid || !validation.clean) {
          setPinError(
            validation.error ?? 'Define primero un PIN (4-6 dígitos) o contraseña (8+ caracteres).',
          );
          return;
        }
        if (hasPinConfigured) {
          const currentOk = await verifyCurrentPinWithLockout(currentPinInput, setPinError);
          if (!currentOk) return;
        }
        try {
          await savePinHash(validation.clean, profile.id);
          await clearPinLockoutState(profile.id);
        } catch {
          if (mountedRef.current) {
            setPinError('No se pudo guardar el PIN en el almacenamiento seguro del dispositivo.');
          }
          return;
        }
        if (!mountedRef.current) return;
        setHasPinConfigured(true);
        setCurrentPinInput('');
        setNewPinInput('');
        onPinConfigured?.();
        updateProfile({ pin_habilitado: true });
        setPinSuccess('Bloqueo con PIN activado de forma segura.');
        return;
      }

      // Desactivar requiere validar el PIN actual si hay uno configurado
      if (hasPinConfigured) {
        const currentOk = await verifyCurrentPinWithLockout(currentPinInput, setPinError);
        if (!currentOk) return;
      }
      try {
        await clearStoredPinHash(profile.id);
        await clearPinLockoutState(profile.id);
      } catch {
        if (mountedRef.current) {
          setPinError('No se pudo eliminar el PIN del almacenamiento seguro del dispositivo.');
        }
        return;
      }
      if (!mountedRef.current) return;
      setHasPinConfigured(false);
      setCurrentPinInput('');
      setNewPinInput('');
      updateProfile({ pin_habilitado: false, biometria_habilitada: false });
      setPinSuccess('Bloqueo por PIN desactivado.');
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
      const validation = validateAccessSecret(newPinInput);
      if (!validation.valid || !validation.clean) {
        setPinError(validation.error ?? 'PIN o contraseña inválida.');
        return;
      }
      if (hasPinConfigured) {
        const currentOk = await verifyCurrentPinWithLockout(currentPinInput, setPinError);
        if (!currentOk) return;
      }
      try {
        await savePinHash(validation.clean, profile.id);
        await clearPinLockoutState(profile.id);
      } catch {
        if (mountedRef.current) {
          setPinError('No se pudo actualizar el PIN en el almacenamiento seguro del dispositivo.');
        }
        return;
      }
      if (!mountedRef.current) return;
      setHasPinConfigured(true);
      setCurrentPinInput('');
      setNewPinInput('');
      onPinConfigured?.();
      if (!profile.pin_habilitado) {
        updateProfile({ pin_habilitado: true });
      }
      setPinSuccess('PIN actualizado y protegido con hash con sal.');
    } finally {
      if (mountedRef.current) {
        setPinBusy(false);
      }
    }
  };

  const handleToggleBiometrics = async (enabled: boolean) => {
    if (!enabled) {
      updateProfile({ biometria_habilitada: false });
      setBiometricStatus(null);
      return;
    }
    if (!profile.pin_habilitado && !hasPinConfigured) {
      updateProfile({ biometria_habilitada: false });
      setBiometricStatus('Activa primero el bloqueo por PIN local antes de habilitar la biometría.');
      return;
    }
    if (Platform.OS === 'web') {
      updateProfile({ biometria_habilitada: false });
      setBiometricStatus('La biometría solo está disponible en dispositivos móviles Android/iOS.');
      return;
    }
    try {
      const compatible = await LocalAuthentication.hasHardwareAsync();
      if (!compatible) {
        updateProfile({ biometria_habilitada: false });
        setBiometricStatus('Este dispositivo no cuenta con sensor biométrico.');
        return;
      }
      const enrolled = await LocalAuthentication.isEnrolledAsync();
      if (!enrolled) {
        updateProfile({ biometria_habilitada: false });
        setBiometricStatus(
          'No hay huella o rostro registrado en los ajustes del dispositivo.',
        );
        return;
      }
      updateProfile({ biometria_habilitada: true });
      setBiometricStatus('Biometría activada correctamente.');
    } catch {
      updateProfile({ biometria_habilitada: false });
      setBiometricStatus('No fue posible verificar el sensor biométrico.');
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

  const handleExport = async (kind: 'json' | 'csv') => {
    setExportError(null);
    const content = kind === 'json' ? exportAsJson() : exportAsCsv();
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      try {
        const blob = new Blob([content], {
          type: kind === 'json' ? 'application/json' : 'text/csv;charset=utf-8;',
        });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `qash-respaldo.${kind}`;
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
      let tempFile: File | null = null;
      try {
        tempFile = new File(Paths.cache, `qash-respaldo-${Date.now()}.${kind}`);
        tempFile.create({ overwrite: true });
        tempFile.write(content);
        if (await Sharing.isAvailableAsync()) {
          await Sharing.shareAsync(tempFile.uri, {
            mimeType: kind === 'json' ? 'application/json' : 'text/csv',
          });
        }
      } catch {
        setExportError(
          'No se pudo compartir el respaldo desde caché; revisa la vista previa local.',
        );
      } finally {
        if (tempFile) {
          try {
            tempFile.delete();
          } catch {
            // Ignorar si ya fue eliminado por el sistema
          }
        }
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
        Apariencia, datos de usuario, moneda base, categorías y privacidad local
      </Text>

      {/* Cuentas Independientes y Sesión */}
      <QashCard style={styles.card} testID="profile-accounts-card">
        <View style={styles.switchRow}>
          <View style={{ flex: 1 }}>
            <Text style={styles.cardTitle}>Cuentas Independientes</Text>
            <Text style={styles.switchHint}>
              Sesión activa: {profile.nombre} ({accounts.length}{' '}
              {accounts.length === 1 ? 'cuenta local' : 'cuentas locales'})
            </Text>
          </View>
          <StatusBadge label="Datos Aislados" tone="success" />
        </View>
        <Text style={styles.switchHint}>
          Cambia o crea una cuenta distinta para otra persona sin mezclar movimientos, metas ni PIN.
        </Text>
        <PrimaryButton
          label="Cambiar / Crear cuenta"
          variant="secondary"
          onPress={() => {
            void signOutAccount();
          }}
          testID="profile-switch-account-btn"
        />
      </QashCard>

      {/* Apariencia / Tema Claro & Oscuro */}
      <QashCard style={styles.card}>
        <Text style={styles.cardTitle}>Apariencia de Qash</Text>
        <Text style={styles.switchHint}>
          Elige el tema visual para la app web y móvil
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

      {/* Datos personales */}
      <QashCard style={styles.card}>
        <Text style={styles.cardTitle}>Perfil de Datos</Text>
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

        <Text style={styles.label}>Correo</Text>
        <TextInput
          value={email}
          onChangeText={(val) => {
            setEmail(val);
            if (profileError) setProfileError(null);
          }}
          maxLength={120}
          style={styles.input}
          placeholderTextColor={colors.textMuted}
          keyboardType="email-address"
          testID="profile-email-input"
        />

        <Text style={styles.label}>Moneda base</Text>
        <View style={styles.rowGap}>
          {(['COP', 'USD', 'EUR'] as CurrencyCode[]).map((curr) => {
            const active = profile.moneda === curr;
            return (
              <Pressable
                key={curr}
                onPress={() => updateProfile({ moneda: curr })}
                style={[styles.chip, active && styles.chipActive]}
              >
                <Text style={[styles.chipText, active && styles.chipTextActive]}>{curr}</Text>
              </Pressable>
            );
          })}
        </View>

        {profileError && <Text style={styles.errorText}>{profileError}</Text>}
        {savedMsg && <Text style={styles.successText}>{savedMsg}</Text>}
        <PrimaryButton label="Guardar Perfil" onPress={handleSaveProfile} testID="profile-save-btn" />
      </QashCard>

      {/* Seguridad y Notificaciones */}
      <QashCard style={styles.card}>
        <Text style={styles.cardTitle}>Privacidad y Notificaciones (Gratis)</Text>

        <View style={styles.switchRow}>
          <View style={{ flex: 1 }}>
            <Text style={styles.switchTitle}>Bloqueo por PIN local</Text>
            <Text style={styles.switchHint}>Protege el acceso a tus finanzas al abrir Qash</Text>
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
              <Text style={styles.label}>PIN o contraseña actual (requerido para cambiar o desactivar)</Text>
              <TextInput
                value={currentPinInput}
                onChangeText={(val) => {
                  setCurrentPinInput(val);
                  if (pinError) setPinError(null);
                }}
                placeholder="Ingresa tu PIN o contraseña actual"
                placeholderTextColor={colors.textMuted}
                autoCapitalize="none"
                secureTextEntry
                maxLength={64}
                style={styles.input}
                testID="profile-current-pin-input"
              />
            </>
          )}

          <Text style={styles.label}>
            {hasPinConfigured
              ? 'Nuevo PIN (4-6 dígitos) o Contraseña (8+ chars)'
              : 'PIN (4-6 dígitos) o Contraseña segura (8+ chars)'}
          </Text>
          <View style={styles.rowGap}>
            <TextInput
              value={newPinInput}
              onChangeText={(val) => {
                setNewPinInput(val);
                if (pinError) setPinError(null);
              }}
              placeholder="Ej. 5839 o Qash2026!"
              placeholderTextColor={colors.textMuted}
              autoCapitalize="none"
              secureTextEntry
              maxLength={64}
              style={[styles.input, { flex: 1 }]}
              testID="profile-pin-input"
            />
            {hasPinConfigured && (
              <PrimaryButton
                label="Cambiar PIN"
                variant="secondary"
                onPress={handleUpdatePinOnly}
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
        </View>

        <View style={styles.switchRow}>
          <View style={{ flex: 1 }}>
            <Text style={styles.switchTitle}>Desbloqueo biométrico</Text>
            <Text style={styles.switchHint}>Huella o rostro del dispositivo (solo app móvil)</Text>
          </View>
          <Switch
            value={profile.biometria_habilitada}
            onValueChange={handleToggleBiometrics}
            trackColor={{ false: colors.surfaceMuted, true: colors.primary }}
            testID="biometric-enable-switch"
          />
        </View>
        {biometricStatus && <Text style={styles.infoText}>{biometricStatus}</Text>}

        <View style={styles.switchRow}>
          <View style={{ flex: 1 }}>
            <Text style={styles.switchTitle}>Captura de notificaciones bancarias</Text>
            <Text style={styles.switchHint}>
              Android NotificationListenerService (100% gratuito on-device)
            </Text>
          </View>
          <Switch
            value={profile.notificaciones_habilitadas}
            onValueChange={(val) => updateProfile({ notificaciones_habilitadas: val })}
            trackColor={{ false: colors.surfaceMuted, true: colors.primary }}
            testID="notifications-enable-switch"
          />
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
                onPress={() => setDeleteCategoryTarget({ id: cat.id, nombre: cat.nombre })}
                testID={`category-delete-${cat.id}`}
              >
                <Ionicons name="close-outline" size={18} color={colors.textMuted} />
              </Pressable>
            </View>
          ))}
        </View>
      </QashCard>

      {/* Respaldo local */}
      <QashCard style={styles.card}>
        <Text style={styles.cardTitle}>Respaldo y Exportación Local</Text>
        <Text style={styles.switchHint}>
          Exporta tus movimientos, préstamos y metas en JSON, o tu historial de transacciones en CSV,
          sin subir datos a la nube.
        </Text>
        <View style={styles.rowGap}>
          <PrimaryButton
            label="Exportar JSON"
            variant="secondary"
            onPress={() => handleExport('json')}
            style={{ flex: 1 }}
            testID="export-json-btn"
          />
          <PrimaryButton
            label="Exportar CSV"
            variant="secondary"
            onPress={() => handleExport('csv')}
            style={{ flex: 1 }}
            testID="export-csv-btn"
          />
        </View>
        {exportError && <Text style={styles.errorText}>{exportError}</Text>}
        <PrimaryButton
          label="Restaurar datos demo"
          variant="danger"
          onPress={() => {
            setResetPinInput('');
            setResetError(null);
            setResetModalOpen(true);
          }}
          testID="profile-reset-demo-btn"
        />
      </QashCard>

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
          <View style={styles.dialog}>
            <Text style={styles.cardTitle}>{exportPreview?.title}</Text>
            <ScrollView style={styles.codeBox}>
              <Text style={styles.codeText}>{exportPreview?.content}</Text>
            </ScrollView>
            <PrimaryButton label="Cerrar" onPress={() => setExportPreview(null)} />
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
              Se perderán tus movimientos, préstamos, metas y PIN actuales y se restaurarán los
              datos iniciales de demostración.
            </Text>
            {(hasPinConfigured || profile.pin_habilitado) && (
              <>
                <Text style={styles.label}>Confirma tu PIN actual para restaurar</Text>
                <TextInput
                  value={resetPinInput}
                  onChangeText={(val) => {
                    setResetPinInput(val);
                    if (resetError) setResetError(null);
                  }}
                  placeholder="Ingresa tu PIN actual"
                  placeholderTextColor={colors.textMuted}
                  keyboardType="numeric"
                  secureTextEntry
                  maxLength={6}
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
    rowGap: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      flexWrap: 'wrap',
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
