import { Ionicons } from '@expo/vector-icons';
import React, { useMemo, useState } from 'react';
import { FlatList, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { EmptyState } from '../../components/EmptyState';
import { PrimaryButton } from '../../components/PrimaryButton';
import { QashCard } from '../../components/QashCard';
import { StatusBadge } from '../../components/StatusBadge';
import { useQash } from '../../context/QashProvider';
import { radii, spacing, typography, type ThemeColors } from '../../styles/theme';
import { useAppTheme } from '../../styles/useAppTheme';
import type { Transaction, TransactionType } from '../../types/models';
import {
  formatCurrency,
  formatLocalYmd,
  formatShortDate,
  getRelativeLocalYmd,
  isValidUserDateInput,
} from '../../utils/formatters';
import { QuickTransactionModal } from './QuickTransactionModal';

export const HistoryScreen: React.FC = () => {
  const { categories, profile, filterTransactions, deleteTransaction } = useQash();
  const { colors } = useAppTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const [query, setQuery] = useState('');
  const [tipoFilter, setTipoFilter] = useState<TransactionType | 'todos'>('todos');
  const [categoryFilter, setCategoryFilter] = useState<string | undefined>(undefined);
  const [desde, setDesde] = useState('');
  const [hasta, setHasta] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<Transaction | null>(null);
  const [editTarget, setEditTarget] = useState<Transaction | null>(null);

  const desdeValid = !desde.trim() || isValidUserDateInput(desde.trim());
  const hastaValid = !hasta.trim() || isValidUserDateInput(hasta.trim());

  const filtered = useMemo(
    () =>
      filterTransactions({
        query,
        tipo: tipoFilter,
        categoria_id: categoryFilter,
        desde: desde.trim() && desdeValid ? desde.trim() : undefined,
        hasta: hasta.trim() && hastaValid ? hasta.trim() : undefined,
      }),
    [filterTransactions, query, tipoFilter, categoryFilter, desde, hasta, desdeValid, hastaValid],
  );

  const categoryMap = useMemo(
    () => new Map(categories.map((c) => [c.id, c])),
    [categories],
  );

  const totalFiltered = useMemo(
    () =>
      filtered.reduce((acc, t) => (t.tipo === 'ingreso' ? acc + t.monto : acc - t.monto), 0),
    [filtered],
  );

  const hasDateFilter = Boolean(desde.trim() || hasta.trim());
  const hasAnyFilter = Boolean(
    query.trim() || tipoFilter !== 'todos' || categoryFilter || hasDateFilter,
  );

  const handleClearAllFilters = () => {
    setQuery('');
    setTipoFilter('todos');
    setCategoryFilter(undefined);
    setDesde('');
    setHasta('');
  };

  const applyRangeShortcut = (shortcut: 'hoy' | 'semana' | 'mes') => {
    const today = new Date();
    const todayYmd = formatLocalYmd(today);
    if (shortcut === 'hoy') {
      setDesde(todayYmd);
      setHasta(todayYmd);
      return;
    }
    if (shortcut === 'semana') {
      setDesde(getRelativeLocalYmd(-6, today));
      setHasta(todayYmd);
      return;
    }
    const monthStart = new Date(today.getFullYear(), today.getMonth(), 1, 12, 0, 0, 0);
    setDesde(formatLocalYmd(monthStart));
    setHasta(todayYmd);
  };

  const renderHeader = () => (
    <View style={styles.headerBlock}>
      <View style={styles.headerTitleRow}>
        <View style={{ flex: 1 }}>
          <Text style={styles.title}>Historial de Movimientos</Text>
          <Text style={styles.subtitle}>
            Busca por concepto, lugar (ej. D1, Nequi) o elige fechas rápidas
          </Text>
        </View>
        {hasAnyFilter && (
          <Pressable
            onPress={handleClearAllFilters}
            style={styles.clearAllBtn}
            testID="history-clear-all-btn"
          >
            <Text style={styles.clearAllText}>Limpiar todo</Text>
          </Pressable>
        )}
      </View>

      <View style={styles.searchBox}>
        <Ionicons name="search-outline" size={18} color={colors.textMuted} />
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="Buscar por descripción, lugar, categoría o monto..."
          placeholderTextColor={colors.textMuted}
          style={styles.searchInput}
          testID="history-search-input"
        />
        {query.length > 0 && (
          <Pressable onPress={() => setQuery('')}>
            <Ionicons name="close-circle" size={18} color={colors.textMuted} />
          </Pressable>
        )}
      </View>

      <View style={styles.dateFilterCard}>
        <View style={styles.dateFilterHeader}>
          <Text style={styles.dateFilterLabel}>Filtrar por fechas</Text>
          {hasDateFilter && (
            <Pressable
              onPress={() => {
                setDesde('');
                setHasta('');
              }}
              testID="history-clear-dates-btn"
            >
              <Text style={styles.clearDatesText}>Limpiar fechas</Text>
            </Pressable>
          )}
        </View>
        <View style={styles.quickDateChipsRow}>
          {[
            ['hoy', 'Hoy'],
            ['semana', 'Últ. 7 días'],
            ['mes', 'Este mes'],
          ].map(([key, label]) => (
            <Pressable
              key={key}
              onPress={() => applyRangeShortcut(key as 'hoy' | 'semana' | 'mes')}
              style={styles.quickDateChip}
              testID={`history-range-${key}`}
            >
              <Text style={styles.quickDateChipText}>{label}</Text>
            </Pressable>
          ))}
        </View>
        <View style={styles.dateInputsRow}>
          <View style={styles.dateInputCol}>
            <Text style={styles.dateFieldCaption}>Desde</Text>
            <TextInput
              value={desde}
              onChangeText={setDesde}
              placeholder="DD/MM/AAAA"
              placeholderTextColor={colors.textMuted}
              style={[styles.dateInput, !desdeValid && styles.dateInputError]}
              testID="history-date-desde"
            />
          </View>
          <View style={styles.dateInputCol}>
            <Text style={styles.dateFieldCaption}>Hasta</Text>
            <TextInput
              value={hasta}
              onChangeText={setHasta}
              placeholder="DD/MM/AAAA"
              placeholderTextColor={colors.textMuted}
              style={[styles.dateInput, !hastaValid && styles.dateInputError]}
              testID="history-date-hasta"
            />
          </View>
        </View>
        {(!desdeValid || !hastaValid) && (
          <Text style={styles.dateErrorText}>
            Usa DD/MM/AAAA (ej. 15/12/2026) o AAAA-MM-DD.
          </Text>
        )}
      </View>

      <View style={styles.typeRow}>
        {(['todos', 'gasto', 'ingreso'] as const).map((item) => {
          const active = tipoFilter === item;
          return (
            <Pressable
              key={item}
              onPress={() => setTipoFilter(item)}
              style={[styles.filterPill, active && styles.filterPillActive]}
            >
              <Text style={[styles.filterText, active && styles.filterTextActive]}>
                {item === 'todos' ? 'Todos' : item === 'gasto' ? 'Gastos' : 'Ingresos'}
              </Text>
            </Pressable>
          );
        })}
      </View>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.catScroll}
        contentContainerStyle={{ paddingRight: spacing.xl }}
      >
        <Pressable
          onPress={() => setCategoryFilter(undefined)}
          style={[styles.catFilterChip, !categoryFilter && styles.catFilterActive]}
        >
          <Text style={styles.catFilterText}>Todas las categorías</Text>
        </Pressable>
        {categories.map((cat) => {
          const active = categoryFilter === cat.id;
          return (
            <Pressable
              key={cat.id}
              onPress={() => setCategoryFilter(active ? undefined : cat.id)}
              style={[
                styles.catFilterChip,
                active && { borderColor: cat.color, backgroundColor: colors.surfaceMuted },
              ]}
            >
              <Text style={styles.catFilterText}>{cat.nombre}</Text>
            </Pressable>
          );
        })}
      </ScrollView>

      <View style={styles.summaryStrip}>
        <Text style={styles.summaryCount}>
          {filtered.length} {filtered.length === 1 ? 'movimiento' : 'movimientos'}
        </Text>
        <View style={{ alignItems: 'flex-end' }}>
          <Text
            style={[
              styles.summaryNet,
              { color: totalFiltered >= 0 ? colors.income : colors.expense },
            ]}
          >
            Balance filtrado: {formatCurrency(totalFiltered, profile.moneda)}
          </Text>
          <Text style={styles.summaryHint}>
            Ingresos menos gastos del filtro (sin descontar ahorro ni préstamos)
          </Text>
        </View>
      </View>
    </View>
  );

  const renderTransactionItem = ({ item: tx }: { item: Transaction }) => {
    const cat = categoryMap.get(tx.categoria_id);
    const isIncome = tx.tipo === 'ingreso';
    return (
      <QashCard style={styles.txCard}>
        <View style={styles.txTop}>
          <View style={styles.txLeft}>
            <View
              style={[
                styles.txIcon,
                { backgroundColor: isIncome ? colors.incomeSoft : colors.expenseSoft },
              ]}
            >
              <Ionicons
                name={(cat?.icono as keyof typeof Ionicons.glyphMap) ?? 'cash-outline'}
                size={18}
                color={cat?.color ?? colors.textPrimary}
              />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.txDesc}>{tx.descripcion}</Text>
              <Text style={styles.txMeta}>
                {cat?.nombre ?? 'General'}
                {tx.ubicacion ? ` · 📍 ${tx.ubicacion}` : ''}
              </Text>
              <Text style={styles.txDate}>{formatShortDate(tx.fecha_registro)}</Text>
            </View>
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
            <View style={styles.badgesRow}>
              <StatusBadge
                label={tx.origen === 'notificacion' ? 'Notificación' : 'Manual'}
                tone={tx.origen === 'notificacion' ? 'info' : 'neutral'}
              />
              <Pressable
                onPress={() => setEditTarget(tx)}
                accessibilityLabel={`Editar ${tx.descripcion}`}
                testID={`history-edit-btn-${tx.id}`}
              >
                <Ionicons name="create-outline" size={16} color={colors.primary} />
              </Pressable>
              <Pressable
                onPress={() => setDeleteTarget(tx)}
                accessibilityLabel={`Eliminar ${tx.descripcion}`}
                testID={`history-delete-btn-${tx.id}`}
              >
                <Ionicons name="trash-outline" size={16} color={colors.textMuted} />
              </Pressable>
            </View>
          </View>
        </View>

        {isIncome && (tx.ahorro_asignado ?? 0) > 0 && (
          <View style={styles.savingsTag}>
            <Ionicons name="shield-checkmark-outline" size={14} color={colors.savings} />
            <Text style={styles.savingsTagText}>
              Reservado a ahorro: {formatCurrency(tx.ahorro_asignado ?? 0, profile.moneda)}
            </Text>
          </View>
        )}
      </QashCard>
    );
  };

  return (
    <View style={styles.container}>
      <FlatList
        data={filtered}
        keyExtractor={(item) => item.id}
        renderItem={renderTransactionItem}
        ListHeaderComponent={renderHeader}
        ItemSeparatorComponent={() => <View style={{ height: spacing.md }} />}
        ListEmptyComponent={
          <QashCard>
            <EmptyState
              icon="search-outline"
              title="No hay coincidencias"
              subtitle="Prueba limpiando el texto de búsqueda o cambiando los filtros."
            />
          </QashCard>
        }
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        initialNumToRender={20}
        maxToRenderPerBatch={15}
        windowSize={7}
        removeClippedSubviews={Platform.OS !== 'web'}
      />

      <QuickTransactionModal
        visible={Boolean(editTarget)}
        editingTransaction={editTarget}
        onClose={() => setEditTarget(null)}
      />

      <Modal
        visible={Boolean(deleteTarget)}
        animationType="fade"
        transparent
        onRequestClose={() => setDeleteTarget(null)}
      >
        <View style={styles.backdropCenter}>
          <View style={styles.dialog}>
            <Text style={styles.dialogTitle}>¿Eliminar movimiento?</Text>
            <Text style={styles.dialogDesc}>
              Se eliminará "{deleteTarget?.descripcion}" por{' '}
              {formatCurrency(deleteTarget?.monto ?? 0, profile.moneda)}. Esta acción no se puede
              deshacer.
            </Text>
            <View style={styles.dialogActions}>
              <PrimaryButton
                label="Cancelar"
                variant="secondary"
                onPress={() => setDeleteTarget(null)}
                style={{ flex: 1 }}
              />
              <PrimaryButton
                label="Eliminar"
                variant="danger"
                onPress={() => {
                  if (deleteTarget) {
                    deleteTransaction(deleteTarget.id);
                    setDeleteTarget(null);
                  }
                }}
                style={{ flex: 1 }}
                testID="history-delete-confirm-btn"
              />
            </View>
          </View>
        </View>
      </Modal>
    </View>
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
    },
    headerBlock: {
      gap: spacing.md,
      marginBottom: spacing.md,
    },
    headerTitleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    clearAllBtn: {
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.xs,
      borderRadius: radii.pill,
      backgroundColor: colors.primarySoft,
      borderWidth: 1,
      borderColor: colors.primary,
    },
    clearAllText: {
      ...typography.micro,
      color: colors.primary,
      fontWeight: '700',
    },
    quickDateChipsRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: spacing.xs,
    },
    quickDateChip: {
      paddingHorizontal: spacing.sm,
      paddingVertical: 4,
      borderRadius: radii.pill,
      backgroundColor: colors.background,
      borderWidth: 1,
      borderColor: colors.border,
    },
    quickDateChipText: {
      ...typography.micro,
      color: colors.textSecondary,
      fontWeight: '600',
    },
    title: {
      ...typography.h1,
      color: colors.textPrimary,
    },
    subtitle: {
      ...typography.caption,
      color: colors.textSecondary,
    },
    searchBox: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: radii.md,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
    },
    searchInput: {
      flex: 1,
      color: colors.textPrimary,
      ...typography.body,
    },
    dateFilterCard: {
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.borderSoft,
      borderRadius: radii.md,
      padding: spacing.md,
      gap: spacing.sm,
    },
    dateFilterHeader: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
    },
    dateFilterLabel: {
      ...typography.caption,
      color: colors.textSecondary,
      fontWeight: '600',
    },
    clearDatesText: {
      ...typography.micro,
      color: colors.accent,
      fontWeight: '700',
    },
    dateInputsRow: {
      flexDirection: 'row',
      gap: spacing.sm,
    },
    dateInputCol: {
      flex: 1,
      gap: 4,
    },
    dateFieldCaption: {
      ...typography.micro,
      color: colors.textMuted,
    },
    dateInput: {
      backgroundColor: colors.background,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: radii.sm,
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.xs + 2,
      color: colors.textPrimary,
      ...typography.caption,
    },
    dateInputError: {
      borderColor: colors.expense,
    },
    dateErrorText: {
      ...typography.micro,
      color: colors.expense,
    },
    typeRow: {
      flexDirection: 'row',
      gap: spacing.sm,
    },
    filterPill: {
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.sm,
      borderRadius: radii.pill,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
    },
    filterPillActive: {
      backgroundColor: colors.primarySoft,
      borderColor: colors.primary,
    },
    filterText: {
      ...typography.caption,
      color: colors.textSecondary,
    },
    filterTextActive: {
      color: colors.primary,
      fontWeight: '700',
    },
    catScroll: {
      flexGrow: 0,
    },
    catFilterChip: {
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.xs,
      borderRadius: radii.pill,
      borderWidth: 1,
      borderColor: colors.border,
      marginRight: spacing.sm,
    },
    catFilterActive: {
      backgroundColor: colors.surfaceMuted,
      borderColor: colors.accent,
    },
    catFilterText: {
      ...typography.caption,
      color: colors.textPrimary,
    },
    summaryStrip: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
    },
    summaryCount: {
      ...typography.caption,
      color: colors.textSecondary,
    },
    summaryNet: {
      ...typography.caption,
      fontWeight: '700',
    },
    summaryHint: {
      ...typography.micro,
      color: colors.textMuted,
      textAlign: 'right',
    },
    list: {
      gap: spacing.md,
    },
    txCard: {
      gap: spacing.sm,
    },
    txTop: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      gap: spacing.md,
    },
    txLeft: {
      flexDirection: 'row',
      gap: spacing.md,
      flex: 1,
    },
    txIcon: {
      width: 38,
      height: 38,
      borderRadius: 12,
      alignItems: 'center',
      justifyContent: 'center',
    },
    txDesc: {
      ...typography.h3,
      color: colors.textPrimary,
    },
    txMeta: {
      ...typography.caption,
      color: colors.textSecondary,
    },
    txDate: {
      ...typography.micro,
      color: colors.textMuted,
      marginTop: 2,
    },
    txRight: {
      alignItems: 'flex-end',
      gap: spacing.xs,
    },
    txAmount: {
      ...typography.h3,
      fontWeight: '700',
    },
    badgesRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
    },
    savingsTag: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      backgroundColor: colors.savingsSoft,
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.xs,
      borderRadius: radii.sm,
      alignSelf: 'flex-start',
    },
    savingsTagText: {
      ...typography.micro,
      color: colors.savings,
    },
    backdropCenter: {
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
      borderWidth: 1,
      borderColor: colors.border,
      width: '100%',
      maxWidth: 440,
      alignSelf: 'center',
    },
    dialogTitle: {
      ...typography.h2,
      color: colors.textPrimary,
    },
    dialogDesc: {
      ...typography.body,
      color: colors.textSecondary,
    },
    dialogActions: {
      flexDirection: 'row',
      gap: spacing.sm,
      marginTop: spacing.xs,
    },
  });
