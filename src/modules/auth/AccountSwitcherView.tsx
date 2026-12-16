import { Ionicons } from '@expo/vector-icons';
import React, { useMemo, useState } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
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
import type { CurrencyCode, LocalAccountSummary, ThemeMode } from '../../types/models';

function maskEmail(email: string): string {
  const parts = email.trim().split('@');
  if (parts.length !== 2) return '***';
  const [local, domain] = parts;
  const visible = local.slice(0, Math.min(2, local.length));
  return `${visible}${'*'.repeat(Math.max(3, local.length - visible.length))}@${domain}`;
}

export const AccountSwitcherView: React.FC = () => {
  const { accounts, createAccount, switchAccount, deleteAccount } = useQash();
  const { colors } = useAppTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const [createOpen, setCreateOpen] = useState(false);
  const [nombre, setNombre] = useState('');
  const [email, setEmail] = useState('');
  const [moneda, setMoneda] = useState<CurrencyCode>('COP');
  const [tema, setTema] = useState<ThemeMode>('claro');
  const [pin, setPin] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<LocalAccountSummary | null>(null);
  const [deleteSecret, setDeleteSecret] = useState('');
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const handleSelectAccount = async (accountId: string) => {
    if (busy) return;
    setBusy(true);
    setListError(null);
    try {
      const res = await switchAccount(accountId);
      if (!res.ok) {
        setListError(res.error ?? 'No se pudo iniciar sesión en esa cuenta.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleCreateAccount = async () => {
    if (busy) return;
    setBusy(true);
    setFormError(null);
    try {
      await createAccount({
        nombre,
        email,
        moneda,
        tema,
        pin: pin.trim() ? pin.trim() : undefined,
        seedDemo: false,
      });
      setNombre('');
      setEmail('');
      setPin('');
      setCreateOpen(false);
    } catch (error) {
      setFormError(
        error instanceof Error ? error.message : 'No se pudo crear la cuenta independiente.',
      );
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget || busy) return;
    setBusy(true);
    setDeleteError(null);
    setListError(null);
    try {
      const res = await deleteAccount(
        deleteTarget.id,
        deleteTarget.pin_habilitado ? deleteSecret : undefined,
      );
      if (!res.ok) {
        setDeleteError(res.error ?? 'No se pudo eliminar la cuenta.');
        return;
      }
      setDeleteSecret('');
      setDeleteError(null);
      setDeleteTarget(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      showsVerticalScrollIndicator={false}
      testID="account-switcher-view"
    >
      <View style={styles.heroHeader}>
        <View style={styles.logoBadge}>
          <Ionicons name="wallet-outline" size={28} color={colors.primary} />
        </View>
        <Text style={styles.title}>Cuentas en Qash</Text>
        <Text style={styles.subtitle}>
          Cada usuario mantiene sus ingresos, gastos, préstamos, metas y PIN completamente aislados
          en este dispositivo.
        </Text>
      </View>

      {listError && <Text style={styles.errorText}>{listError}</Text>}

      <View style={styles.accountList}>
        {accounts.map((acc) => {
          const initial = acc.nombre.trim().charAt(0).toUpperCase() || 'Q';
          return (
            <QashCard key={acc.id} style={styles.accountCard}>
              <View style={styles.accountRow}>
                <View style={styles.avatarCircle}>
                  <Text style={styles.avatarInitial}>{initial}</Text>
                </View>
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={styles.accountName}>{acc.nombre}</Text>
                  <Text style={styles.accountEmail}>{maskEmail(acc.email)}</Text>
                  <View style={styles.badgesRow}>
                    <StatusBadge label={acc.moneda} tone="neutral" />
                    <StatusBadge
                      label={acc.pin_habilitado ? 'Protegida (Hash)' : 'Sin clave'}
                      tone={acc.pin_habilitado ? 'success' : 'warning'}
                    />
                  </View>
                </View>
              </View>

              <View style={styles.cardActions}>
                <PrimaryButton
                  label="Entrar"
                  onPress={() => {
                    void handleSelectAccount(acc.id);
                  }}
                  disabled={busy}
                  style={{ flex: 1 }}
                  testID={`account-enter-btn-${acc.id}`}
                />
                {accounts.length > 1 && (
                  <Pressable
                    onPress={() => {
                      setDeleteSecret('');
                      setDeleteError(null);
                      setDeleteTarget(acc);
                    }}
                    style={styles.deleteBtn}
                    accessibilityLabel={`Eliminar cuenta ${acc.nombre}`}
                    testID={`account-delete-btn-${acc.id}`}
                  >
                    <Ionicons name="trash-outline" size={18} color={colors.expense} />
                  </Pressable>
                )}
              </View>
            </QashCard>
          );
        })}
      </View>

      <PrimaryButton
        label="+ Crear nueva cuenta personal"
        variant="secondary"
        onPress={() => {
          setFormError(null);
          setCreateOpen(true);
        }}
        testID="account-create-open-btn"
      />

      <Modal
        visible={createOpen}
        animationType="fade"
        transparent
        onRequestClose={() => setCreateOpen(false)}
      >
        <View style={styles.backdrop}>
          <View style={styles.dialog}>
            <Text style={styles.modalTitle}>Nueva Cuenta Independiente</Text>
            <Text style={styles.modalSubtitle}>
              Comienza con saldo en $0 y almacenamiento aislado para una nueva persona.
            </Text>

            <Text style={styles.label}>Nombre completo</Text>
            <TextInput
              value={nombre}
              onChangeText={(v) => {
                setNombre(v);
                if (formError) setFormError(null);
              }}
              placeholder="Ej. María Fernanda"
              placeholderTextColor={colors.textMuted}
              maxLength={80}
              style={styles.input}
              testID="new-account-name-input"
            />

            <Text style={styles.label}>Correo electrónico</Text>
            <TextInput
              value={email}
              onChangeText={(v) => {
                setEmail(v);
                if (formError) setFormError(null);
              }}
              placeholder="Ej. maria@correo.com"
              placeholderTextColor={colors.textMuted}
              keyboardType="email-address"
              autoCapitalize="none"
              maxLength={120}
              style={styles.input}
              testID="new-account-email-input"
            />

            <Text style={styles.label}>Moneda base</Text>
            <View style={styles.rowGap}>
              {(['COP', 'USD', 'EUR'] as CurrencyCode[]).map((c) => {
                const active = moneda === c;
                return (
                  <Pressable
                    key={c}
                    onPress={() => setMoneda(c)}
                    style={[styles.chip, active && styles.chipActive]}
                  >
                    <Text style={[styles.chipText, active && styles.chipTextActive]}>{c}</Text>
                  </Pressable>
                );
              })}
            </View>

            <Text style={styles.label}>Tema preferido</Text>
            <View style={styles.rowGap}>
              {([
                ['claro', 'Claro'],
                ['oscuro', 'Oscuro'],
              ] as Array<[ThemeMode, string]>).map(([mode, label]) => {
                const active = tema === mode;
                return (
                  <Pressable
                    key={mode}
                    onPress={() => setTema(mode)}
                    style={[styles.chip, active && styles.chipActive]}
                  >
                    <Text style={[styles.chipText, active && styles.chipTextActive]}>{label}</Text>
                  </Pressable>
                );
              })}
            </View>

            <Text style={styles.label}>
              PIN (4-6 dígitos) o Contraseña segura (8+ caracteres) — opcional
            </Text>
            <TextInput
              value={pin}
              onChangeText={(v) => {
                setPin(v);
                if (formError) setFormError(null);
              }}
              placeholder="Ej. 5839 o Qash2026! (vacío = sin clave)"
              placeholderTextColor={colors.textMuted}
              autoCapitalize="none"
              secureTextEntry
              maxLength={64}
              style={styles.input}
              testID="new-account-pin-input"
            />

            {formError && <Text style={styles.errorText}>{formError}</Text>}

            <View style={styles.rowGap}>
              <PrimaryButton
                label="Cancelar"
                variant="secondary"
                onPress={() => setCreateOpen(false)}
                style={{ flex: 1 }}
              />
              <PrimaryButton
                label={busy ? 'Creando...' : 'Crear cuenta'}
                onPress={() => {
                  void handleCreateAccount();
                }}
                disabled={busy}
                style={{ flex: 1 }}
                testID="new-account-submit-btn"
              />
            </View>
          </View>
        </View>
      </Modal>

      <Modal
        visible={Boolean(deleteTarget)}
        animationType="fade"
        transparent
        onRequestClose={() => {
          setDeleteSecret('');
          setDeleteError(null);
          setDeleteTarget(null);
        }}
      >
        <View style={styles.backdrop}>
          <View style={styles.dialog}>
            <Text style={styles.modalTitle}>¿Eliminar cuenta local?</Text>
            <Text style={styles.modalSubtitle}>
              Se borrarán únicamente los datos y el acceso de "{deleteTarget?.nombre}". Las demás
              cuentas permanecerán intactas.
            </Text>
            {deleteTarget?.pin_habilitado && (
              <>
                <Text style={styles.label}>Confirma el PIN o contraseña de esta cuenta</Text>
                <TextInput
                  value={deleteSecret}
                  onChangeText={(v) => {
                    setDeleteSecret(v);
                    if (deleteError) setDeleteError(null);
                  }}
                  placeholder="PIN o contraseña actual"
                  placeholderTextColor={colors.textMuted}
                  autoCapitalize="none"
                  secureTextEntry
                  maxLength={64}
                  style={styles.input}
                  testID="delete-account-pin-input"
                />
              </>
            )}
            {deleteError && <Text style={styles.errorText}>{deleteError}</Text>}
            <View style={styles.rowGap}>
              <PrimaryButton
                label="Cancelar"
                variant="secondary"
                onPress={() => {
                  setDeleteSecret('');
                  setDeleteError(null);
                  setDeleteTarget(null);
                }}
                style={{ flex: 1 }}
              />
              <PrimaryButton
                label="Eliminar cuenta"
                variant="danger"
                onPress={() => {
                  void handleConfirmDelete();
                }}
                disabled={busy}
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
      padding: spacing.xl,
      gap: spacing.lg,
    },
    heroHeader: {
      alignItems: 'center',
      gap: spacing.sm,
      marginTop: spacing.md,
    },
    logoBadge: {
      width: 56,
      height: 56,
      borderRadius: 28,
      backgroundColor: colors.primarySoft,
      alignItems: 'center',
      justifyContent: 'center',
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
    accountList: {
      gap: spacing.md,
    },
    accountCard: {
      gap: spacing.md,
    },
    accountRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.md,
    },
    avatarCircle: {
      width: 44,
      height: 44,
      borderRadius: 22,
      backgroundColor: colors.primarySoft,
      alignItems: 'center',
      justifyContent: 'center',
    },
    avatarInitial: {
      ...typography.h2,
      color: colors.primary,
    },
    accountName: {
      ...typography.h3,
      color: colors.textPrimary,
    },
    accountEmail: {
      ...typography.caption,
      color: colors.textSecondary,
    },
    badgesRow: {
      flexDirection: 'row',
      gap: spacing.xs,
      marginTop: 4,
    },
    cardActions: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
    },
    deleteBtn: {
      width: 44,
      height: 44,
      borderRadius: radii.md,
      borderWidth: 1,
      borderColor: colors.border,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.expenseSoft,
    },
    errorText: {
      ...typography.caption,
      color: colors.expense,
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
      gap: spacing.sm,
      width: '100%',
      maxWidth: 460,
      alignSelf: 'center',
    },
    modalTitle: {
      ...typography.h2,
      color: colors.textPrimary,
    },
    modalSubtitle: {
      ...typography.caption,
      color: colors.textSecondary,
    },
    label: {
      ...typography.caption,
      color: colors.textSecondary,
      marginTop: 4,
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
    chip: {
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.xs + 2,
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
  });
