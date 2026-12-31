import { Ionicons } from '@expo/vector-icons';
import React, { useMemo, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { EmptyState } from '../../components/EmptyState';
import { PrimaryButton } from '../../components/PrimaryButton';
import { QashCard } from '../../components/QashCard';
import { StatusBadge } from '../../components/StatusBadge';
import { UserAvatarBadge } from '../../components/UserAvatarBadge';
import { useQash } from '../../context/QashProvider';
import { notificationListenerBridge } from '../../services/notifications/notificationBridge';
import { radii, spacing, typography, type ThemeColors } from '../../styles/theme';
import { useAppTheme } from '../../styles/useAppTheme';
import type { LoanDirection, TransactionType } from '../../types/models';
import { buildExpenseBreakdown, formatCurrency, formatShortDate } from '../../utils/formatters';
import { CategoryDonutChart } from './CategoryDonutChart';

interface DashboardScreenProps {
  onOpenQuickAdd: (initialType: TransactionType) => void;
  onNavigateTab: (tab: 'history' | 'loans' | 'savings' | 'profile') => void;
  onNavigateLoans?: (direction: 'todos' | LoanDirection) => void;
}

export const DashboardScreen: React.FC<DashboardScreenProps> = ({
  onOpenQuickAdd,
  onNavigateTab,
  onNavigateLoans,
}) => {
  const {
    profile,
    summary,
    transactions,
    categories,
    pendingNotifications,
    confirmPendingNotification,
    dismissPendingNotification,
    simulateIncomingNotification,
  } = useQash();

  const { colors, isDark, toggleTheme } = useAppTheme();
  const { width } = useWindowDimensions();
  const isWideWeb = Platform.OS === 'web' && width >= 900;
  const hasNativeBankListener = notificationListenerBridge.isSupported();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const [selectedNotifId, setSelectedNotifId] = useState<string | null>(null);
  const [selectedNotifCategory, setSelectedNotifCategory] = useState<string>('cat-food');

  const breakdown = useMemo(
    () => buildExpenseBreakdown(transactions, categories),
    [transactions, categories],
  );

  const recentTransactions = useMemo(
    () =>
      [...transactions]
        .sort((a, b) => new Date(b.fecha_registro).getTime() - new Date(a.fecha_registro).getTime())
        .slice(0, 5),
    [transactions],
  );

  const categoryMap = useMemo(
    () => new Map(categories.map((c) => [c.id, c])),
    [categories],
  );

  const firstPending =
    pendingNotifications.find((n) => n.id === selectedNotifId) ?? pendingNotifications[0];
  const otherPending = useMemo(
    () => (firstPending ? pendingNotifications.filter((n) => n.id !== firstPending.id) : []),
    [pendingNotifications, firstPending],
  );
  const pendingCategories = useMemo(
    () => categories.filter((c) => c.tipo === (firstPending?.tipo ?? 'gasto')),
    [categories, firstPending?.tipo],
  );

  const activeCategoryForNotif =
    pendingCategories.find((c) => c.id === selectedNotifCategory)?.id ??
    pendingCategories[0]?.id ??
    categories[0]?.id;

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      showsVerticalScrollIndicator={false}
    >
      {/* Encabezado interactivo con avatar y cambio rápido de tema */}
      <View style={styles.headerRow}>
        <Pressable
          onPress={() => onNavigateTab('profile')}
          style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minWidth: 0 }}
          accessibilityLabel="Ir al perfil de usuario"
        >
          <UserAvatarBadge
            name={profile.nombre}
            imageUri={profile.avatar_imagen_uri}
            iconName={profile.avatar_icono}
            size={40}
          />
          <View style={{ flex: 1, minWidth: 0 }}>
            <View style={styles.greetingInline}>
              <Text style={styles.greeting} numberOfLines={1}>
                Hola, {profile.nombre.split(' ')[0]}
              </Text>
              <View style={styles.currencyPill}>
                <Text style={styles.currencyPillText}>{profile.moneda}</Text>
              </View>
            </View>
            <Text style={styles.subtitle} numberOfLines={1}>
              Tu dinero en tiempo real
            </Text>
          </View>
        </Pressable>

        <View style={styles.headerActions}>
          <Pressable
            onPress={toggleTheme}
            style={styles.themeToggleBtn}
            accessibilityLabel="Cambiar tema claro u oscuro"
            testID="theme-toggle-btn"
          >
            <Ionicons
              name={isDark ? 'sunny-outline' : 'moon-outline'}
              size={18}
              color={colors.primary}
            />
            <Text style={styles.themeToggleText}>{isDark ? 'Claro' : 'Oscuro'}</Text>
          </Pressable>

          <Pressable
            onPress={() => onNavigateTab('profile')}
            style={styles.avatarButton}
            accessibilityLabel="Abrir perfil"
          >
            <Ionicons name="person-outline" size={20} color={colors.primary} />
          </Pressable>
        </View>
      </View>

      {/* Tarjeta principal de saldo real */}
      <QashCard elevated style={styles.heroCard}>
        <View style={styles.heroTopRow}>
          <Text style={styles.heroLabel}>Saldo Disponible Real</Text>
          <StatusBadge label="100% tuyo · Sin internet" tone="success" />
        </View>
        <Text
          style={[
            styles.heroAmount,
            summary.saldo_disponible < 0 && { color: colors.expense },
          ]}
        >
          {formatCurrency(summary.saldo_disponible, profile.moneda)}
        </Text>
        <Text style={styles.heroHelper}>
          Dinero libre para gastar hoy (sin contar tu ahorro reservado ni lo que prestaste)
        </Text>
        {summary.saldo_disponible < 0 && (
          <View style={styles.overdraftBanner} testID="dashboard-overdraft-banner">
            <Ionicons name="warning-outline" size={16} color={colors.expense} />
            <Text style={styles.overdraftText}>
              Tu saldo quedó en negativo porque registraste más salidas que dinero disponible.
            </Text>
          </View>
        )}

        <View style={styles.quickActionRow}>
          <PrimaryButton
            label="+ Gasto rápido"
            variant="danger"
            onPress={() => onOpenQuickAdd('gasto')}
            style={styles.quickBtn}
            testID="dashboard-add-expense"
          />
          <PrimaryButton
            label="+ Ingreso"
            variant="primary"
            onPress={() => onOpenQuickAdd('ingreso')}
            style={styles.quickBtn}
            testID="dashboard-add-income"
          />
        </View>
      </QashCard>

      {/* Tarjetas resumen */}
      <View style={styles.metricsGrid}>
        <Pressable style={styles.metricHalf} onPress={() => onNavigateTab('savings')}>
          <QashCard style={styles.metricCard}>
            <View style={[styles.iconCircle, { backgroundColor: colors.savingsSoft }]}>
              <Ionicons name="shield-checkmark-outline" size={18} color={colors.savings} />
            </View>
            <Text style={styles.metricLabel}>Ahorro Acumulado</Text>
            <Text style={[styles.metricValue, { color: colors.savings }]}>
              {formatCurrency(summary.saldo_ahorro, profile.moneda)}
            </Text>
          </QashCard>
        </Pressable>

        <Pressable style={styles.metricHalf} onPress={() => onNavigateTab('history')}>
          <QashCard style={styles.metricCard}>
            <View style={[styles.iconCircle, { backgroundColor: colors.expenseSoft }]}>
              <Ionicons name="trending-down-outline" size={18} color={colors.expense} />
            </View>
            <Text style={styles.metricLabel}>Gastos Acumulados</Text>
            <Text style={[styles.metricValue, { color: colors.expense }]}>
              {formatCurrency(summary.total_gastos, profile.moneda)}
            </Text>
          </QashCard>
        </Pressable>

        <Pressable
          style={styles.metricHalf}
          onPress={() =>
            onNavigateLoans ? onNavigateLoans('por_cobrar') : onNavigateTab('loans')
          }
          testID="dashboard-card-receivable"
        >
          <QashCard style={styles.metricCard}>
            <View style={[styles.iconCircle, { backgroundColor: colors.accentSoft }]}>
              <Ionicons name="arrow-up-circle-outline" size={18} color={colors.accent} />
            </View>
            <Text style={styles.metricLabel}>Por Cobrar</Text>
            <Text style={[styles.metricValue, { color: colors.accent }]}>
              {formatCurrency(summary.total_por_cobrar, profile.moneda)}
            </Text>
          </QashCard>
        </Pressable>

        <Pressable
          style={styles.metricHalf}
          onPress={() =>
            onNavigateLoans ? onNavigateLoans('por_pagar') : onNavigateTab('loans')
          }
          testID="dashboard-card-payable"
        >
          <QashCard style={styles.metricCard}>
            <View style={[styles.iconCircle, { backgroundColor: colors.warningSoft }]}>
              <Ionicons name="arrow-down-circle-outline" size={18} color={colors.warning} />
            </View>
            <Text style={styles.metricLabel}>Deudas por Pagar</Text>
            <Text style={[styles.metricValue, { color: colors.warning }]}>
              {formatCurrency(summary.total_por_pagar, profile.moneda)}
            </Text>
          </QashCard>
        </Pressable>
      </View>

      {/* Banner interactivo de notificaciones detectadas */}
      {profile.notificaciones_habilitadas &&
        (firstPending ? (
          <QashCard style={styles.notifCard}>
            <View style={styles.notifHeader}>
              <View style={styles.notifTitleWrap}>
                <Ionicons name="notifications-outline" size={18} color={colors.accent} />
                <Text style={styles.notifTitle}>
                  Movimiento {firstPending.app_origen.toUpperCase()} detectado
                </Text>
              </View>
              <StatusBadge
                label={`${pendingNotifications.length} ${pendingNotifications.length === 1 ? 'pendiente' : 'pendientes'}`}
                tone="info"
              />
            </View>
            <Text style={styles.notifRaw}>{firstPending.texto_original}</Text>
            <Text style={styles.notifAmount}>
              {firstPending.tipo === 'gasto' ? '-' : '+'}
              {formatCurrency(firstPending.monto, profile.moneda)}
            </Text>
            {firstPending.tipo === 'gasto' && firstPending.monto > summary.saldo_disponible && (
              <Text style={styles.notifOverdraftHint}>
                Aviso: confirmar este gasto dejará tu saldo disponible en{' '}
                {formatCurrency(summary.saldo_disponible - firstPending.monto, profile.moneda)}.
              </Text>
            )}
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chipScroll}>
              {pendingCategories.map((cat) => {
                const active = activeCategoryForNotif === cat.id;
                return (
                  <Pressable
                    key={cat.id}
                    onPress={() => setSelectedNotifCategory(cat.id)}
                    style={[
                      styles.catChip,
                      active && { borderColor: cat.color, backgroundColor: colors.surfaceMuted },
                    ]}
                  >
                    <Text style={styles.catChipText}>{cat.nombre}</Text>
                  </Pressable>
                );
              })}
            </ScrollView>
            <View style={styles.notifActions}>
              <PrimaryButton
                label="Descartar"
                variant="ghost"
                onPress={() => dismissPendingNotification(firstPending.id)}
                style={styles.notifDismissBtn}
              />
              <PrimaryButton
                label="Confirmar con 1 toque"
                variant="primary"
                onPress={() => {
                  if (activeCategoryForNotif) {
                    confirmPendingNotification(
                      firstPending.id,
                      activeCategoryForNotif,
                      firstPending.comercio_o_contacto,
                    );
                  }
                }}
                style={styles.notifConfirmBtn}
                testID="confirm-notification-btn"
              />
            </View>
            {otherPending.length > 0 && (
              <View style={styles.otherNotifList}>
                <Text style={styles.otherNotifLabel}>En espera ({otherPending.length}):</Text>
                {otherPending.slice(0, 3).map((item) => (
                  <Pressable
                    key={item.id}
                    onPress={() => setSelectedNotifId(item.id)}
                    style={styles.otherNotifRow}
                    testID={`select-pending-notif-${item.id}`}
                  >
                    <Text style={styles.otherNotifText} numberOfLines={1}>
                      {item.app_origen.toUpperCase()} · {item.comercio_o_contacto ?? item.texto_original}
                    </Text>
                    <Text style={styles.otherNotifAmount}>
                      {item.tipo === 'gasto' ? '-' : '+'}
                      {formatCurrency(item.monto, profile.moneda)}
                    </Text>
                  </Pressable>
                ))}
              </View>
            )}
          </QashCard>
        ) : (
          <QashCard style={styles.notifEmptyCard}>
            <View style={styles.notifHeader}>
              <View style={styles.notifTitleWrap}>
                <Ionicons name="notifications-outline" size={18} color={colors.primary} />
                <Text style={styles.notifTitle}>
                  {Platform.OS === 'web'
                    ? 'Lectura automática de bancos disponible solo en versión Android con lector'
                    : hasNativeBankListener
                      ? 'Detección automática de alertas bancarias activa (Android)'
                      : 'Modo seguro local activo · Registra movimientos en segundos con +'}
                </Text>
              </View>
              {__DEV__ && Platform.OS !== 'web' && (
                <Pressable
                  onPress={() =>
                    simulateIncomingNotification({
                      app_origen: 'nequi',
                      tipo: 'gasto',
                      monto: 22000,
                      comercio_o_contacto: 'D1 Barrio',
                      texto_original: 'Nequi: Enviaste $22.000 a D1 Barrio.',
                    })
                  }
                >
                  <Text style={styles.simLink}>Simular alerta</Text>
                </Pressable>
              )}
            </View>
          </QashCard>
        ))}

      {/* Gráfico por categorías */}
      <QashCard>
        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>Desglose por Categoría</Text>
          <Text style={styles.sectionHint}>Toca una categoría</Text>
        </View>
        {breakdown.length > 0 ? (
          <CategoryDonutChart
            items={breakdown}
            totalSpent={summary.total_gastos}
            currency={profile.moneda}
          />
        ) : (
          <EmptyState
            icon="pie-chart-outline"
            title="Sin gastos aún"
            subtitle="Registra tu primer gasto con el botón + para ver la gráfica por categoría."
          />
        )}
      </QashCard>

      {/* Movimientos recientes */}
      <QashCard>
        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>Movimientos Recientes</Text>
          <Pressable onPress={() => onNavigateTab('history')}>
            <Text style={styles.linkText}>Ver historial →</Text>
          </Pressable>
        </View>

        {recentTransactions.length === 0 ? (
          <EmptyState
            icon="receipt-outline"
            title="Sin movimientos registrados"
            subtitle={
              isWideWeb
                ? 'Pulsa «+ Nuevo movimiento» para registrar tu primer gasto o ingreso.'
                : 'Toca el botón + para registrar un gasto o ingreso.'
            }
          />
        ) : (
          <View style={styles.txList}>
            {recentTransactions.map((tx) => {
              const cat = categoryMap.get(tx.categoria_id);
              const isIncome = tx.tipo === 'ingreso';
              return (
                <View key={tx.id} style={styles.txRow}>
                  <View
                    style={[
                      styles.txIcon,
                      { backgroundColor: isIncome ? colors.incomeSoft : colors.expenseSoft },
                    ]}
                  >
                    <Ionicons
                      name={(cat?.icono as keyof typeof Ionicons.glyphMap) ?? 'cash-outline'}
                      size={18}
                      color={cat?.color ?? (isIncome ? colors.income : colors.expense)}
                    />
                  </View>
                  <View style={styles.txInfo}>
                    <Text style={styles.txDesc} numberOfLines={1}>
                      {tx.descripcion}
                    </Text>
                    <Text style={styles.txMeta} numberOfLines={1}>
                      {cat?.nombre ?? 'General'}
                      {tx.ubicacion ? ` · ${tx.ubicacion}` : ''} · {formatShortDate(tx.fecha_registro)}
                    </Text>
                  </View>
                  <View style={styles.txRight}>
                    <Text
                      style={[
                        styles.txAmount,
                        { color: isIncome ? colors.income : colors.expense },
                      ]}
                    >
                      {isIncome ? '+' : '-'}
                      {formatCurrency(tx.monto, profile.moneda)}
                    </Text>
                    {tx.origen === 'notificacion' && <Text style={styles.txOrigin}>Auto</Text>}
                  </View>
                </View>
              );
            })}
          </View>
        )}
      </QashCard>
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
      paddingBottom: 110,
      gap: spacing.lg,
    },
    headerRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      gap: spacing.sm,
    },
    headerActions: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
    },
    themeToggleBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      paddingHorizontal: spacing.sm + 2,
      paddingVertical: spacing.xs + 2,
      borderRadius: radii.pill,
      backgroundColor: colors.primarySoft,
      borderWidth: 1,
      borderColor: colors.border,
    },
    themeToggleText: {
      ...typography.caption,
      color: colors.primary,
      fontWeight: '700',
    },
    greetingInline: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs,
    },
    currencyPill: {
      paddingHorizontal: 6,
      paddingVertical: 2,
      borderRadius: radii.pill,
      backgroundColor: colors.surfaceMuted,
      borderWidth: 1,
      borderColor: colors.borderSoft,
    },
    currencyPillText: {
      ...typography.micro,
      color: colors.primary,
      fontWeight: '700',
    },
    greeting: {
      ...typography.h1,
      color: colors.textPrimary,
      flexShrink: 1,
    },
    overdraftBanner: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs,
      backgroundColor: colors.expenseSoft,
      borderRadius: radii.sm,
      padding: spacing.sm,
    },
    overdraftText: {
      ...typography.micro,
      color: colors.expense,
      fontWeight: '600',
      flex: 1,
    },
    notifOverdraftHint: {
      ...typography.micro,
      color: colors.warning,
      backgroundColor: colors.warningSoft,
      padding: spacing.xs,
      borderRadius: radii.sm,
      fontWeight: '600',
    },
    subtitle: {
      ...typography.caption,
      color: colors.textSecondary,
      marginTop: 2,
    },
    avatarButton: {
      width: 40,
      height: 40,
      borderRadius: 20,
      backgroundColor: colors.primarySoft,
      borderWidth: 1,
      borderColor: colors.primary,
      alignItems: 'center',
      justifyContent: 'center',
    },
    heroCard: {
      gap: spacing.sm,
      borderColor: colors.primarySoft,
    },
    heroTopRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      gap: spacing.sm,
      flexWrap: 'wrap',
    },
    heroLabel: {
      ...typography.caption,
      color: colors.textSecondary,
      textTransform: 'uppercase',
      letterSpacing: 0.6,
    },
    heroAmount: {
      ...typography.hero,
      color: colors.textPrimary,
    },
    heroHelper: {
      ...typography.caption,
      color: colors.textMuted,
    },
    quickActionRow: {
      flexDirection: 'row',
      gap: spacing.md,
      marginTop: spacing.sm,
    },
    quickBtn: {
      flex: 1,
    },
    metricsGrid: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: spacing.md,
    },
    metricHalf: {
      width: '48%',
      flexGrow: 1,
    },
    metricCard: {
      gap: spacing.xs,
    },
    iconCircle: {
      width: 32,
      height: 32,
      borderRadius: 16,
      alignItems: 'center',
      justifyContent: 'center',
      marginBottom: 2,
    },
    metricLabel: {
      ...typography.caption,
      color: colors.textSecondary,
    },
    metricValue: {
      ...typography.h2,
    },
    notifCard: {
      borderColor: colors.accent,
      gap: spacing.sm,
    },
    notifEmptyCard: {
      paddingVertical: spacing.md,
    },
    notifHeader: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      gap: spacing.sm,
    },
    notifTitleWrap: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      flex: 1,
    },
    notifTitle: {
      ...typography.h3,
      color: colors.textPrimary,
      flexShrink: 1,
    },
    notifRaw: {
      ...typography.body,
      color: colors.textSecondary,
    },
    notifAmount: {
      ...typography.h2,
      color: colors.textPrimary,
    },
    chipScroll: {
      flexGrow: 0,
    },
    catChip: {
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.xs,
      borderRadius: radii.pill,
      borderWidth: 1,
      borderColor: colors.border,
      marginRight: spacing.sm,
    },
    catChipText: {
      ...typography.caption,
      color: colors.textPrimary,
    },
    notifActions: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      marginTop: spacing.xs,
    },
    notifDismissBtn: {
      paddingHorizontal: spacing.md,
    },
    notifConfirmBtn: {
      flex: 1,
      paddingHorizontal: spacing.md,
    },
    otherNotifList: {
      marginTop: spacing.xs,
      paddingTop: spacing.sm,
      borderTopWidth: 1,
      borderTopColor: colors.borderSoft,
      gap: spacing.xs,
    },
    otherNotifLabel: {
      ...typography.micro,
      color: colors.textMuted,
      textTransform: 'uppercase',
    },
    otherNotifRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      paddingVertical: 6,
      paddingHorizontal: spacing.sm,
      borderRadius: radii.sm,
      backgroundColor: colors.surfaceMuted,
    },
    otherNotifText: {
      ...typography.caption,
      color: colors.textPrimary,
      flex: 1,
    },
    otherNotifAmount: {
      ...typography.caption,
      color: colors.accent,
      fontWeight: '700',
    },
    simLink: {
      ...typography.caption,
      color: colors.accent,
      fontWeight: '700',
    },
    sectionHeader: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      marginBottom: spacing.md,
    },
    sectionTitle: {
      ...typography.h2,
      color: colors.textPrimary,
    },
    sectionHint: {
      ...typography.caption,
      color: colors.textMuted,
    },
    linkText: {
      ...typography.caption,
      color: colors.primary,
      fontWeight: '700',
    },
    txList: {
      gap: spacing.md,
    },
    txRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.md,
    },
    txIcon: {
      width: 38,
      height: 38,
      borderRadius: 12,
      alignItems: 'center',
      justifyContent: 'center',
    },
    txInfo: {
      flex: 1,
      gap: 2,
    },
    txDesc: {
      ...typography.h3,
      color: colors.textPrimary,
    },
    txMeta: {
      ...typography.caption,
      color: colors.textSecondary,
    },
    txRight: {
      alignItems: 'flex-end',
    },
    txAmount: {
      ...typography.h3,
      fontWeight: '700',
    },
    txOrigin: {
      ...typography.micro,
      color: colors.accent,
    },
  });
