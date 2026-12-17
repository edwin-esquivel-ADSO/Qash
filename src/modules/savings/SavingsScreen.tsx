import { Ionicons } from '@expo/vector-icons';
import React, { useEffect, useMemo, useState } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { EmptyState } from '../../components/EmptyState';
import { PrimaryButton } from '../../components/PrimaryButton';
import { QashCard } from '../../components/QashCard';
import { StatusBadge } from '../../components/StatusBadge';
import { useQash } from '../../context/QashProvider';
import { radii, spacing, typography, type ThemeColors } from '../../styles/theme';
import { useAppTheme } from '../../styles/useAppTheme';
import type { SavingsGoal, SavingsRuleMode } from '../../types/models';
import {
  computeGoalFundingCapacity,
} from '../shared/qashAccounting';
import {
  formatCalendarYmd,
  formatCurrency,
  getRelativeLocalYmd,
  parseAmountInput,
  parseHumanDateToYmd,
  sanitizePositiveAmountInput,
} from '../../utils/formatters';

export const SavingsScreen: React.FC = () => {
  const {
    profile,
    summary,
    transactions,
    loanPayments,
    loans,
    categories,
    pendingNotifications,
    savingsGoals,
    updateProfile,
    addSavingsGoal,
    contributeToGoal,
    deleteSavingsGoal,
  } = useQash();
  const { colors } = useAppTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const [ruleMode, setRuleMode] = useState<SavingsRuleMode>(
    profile.modo_ahorro_default ?? 'porcentaje',
  );
  const [customPctRaw, setCustomPctRaw] = useState(String(profile.porcentaje_ahorro_default));
  const [customFixedRaw, setCustomFixedRaw] = useState(
    profile.monto_ahorro_default && profile.monto_ahorro_default > 0
      ? String(profile.monto_ahorro_default)
      : '',
  );
  const [ruleError, setRuleError] = useState<string | null>(null);
  const [ruleSavedMsg, setRuleSavedMsg] = useState<string | null>(null);

  const [goalModalOpen, setGoalModalOpen] = useState(false);
  const [titulo, setTitulo] = useState('');
  const [objetivoRaw, setObjetivoRaw] = useState('');
  const [inicialRaw, setInicialRaw] = useState('');
  const [fechaLimite, setFechaLimite] = useState('');
  const [goalError, setGoalError] = useState<string | null>(null);

  const [contributeTarget, setContributeTarget] = useState<SavingsGoal | null>(null);
  const [aporteRaw, setAporteRaw] = useState('');
  const [aporteSource, setAporteSource] = useState<'auto' | 'reserve'>('auto');
  const [aporteError, setAporteError] = useState<string | null>(null);

  const [deleteGoalTarget, setDeleteGoalTarget] = useState<SavingsGoal | null>(null);

  const fundingOverview = useMemo(
    () =>
      computeGoalFundingCapacity(
        {
          profile,
          categories,
          transactions,
          loans,
          loanPayments,
          savingsGoals,
          pendingNotifications,
        },
        parseAmountInput(aporteRaw),
      ),
    [
      profile,
      categories,
      transactions,
      loans,
      loanPayments,
      savingsGoals,
      pendingNotifications,
      aporteRaw,
    ],
  );
  const totalEnMetas = useMemo(
    () => savingsGoals.reduce((acc, g) => acc + Math.max(0, g.monto_actual), 0),
    [savingsGoals],
  );

  useEffect(() => {
    setRuleMode(profile.modo_ahorro_default ?? 'porcentaje');
    setCustomPctRaw(String(profile.porcentaje_ahorro_default));
    setCustomFixedRaw(
      profile.monto_ahorro_default && profile.monto_ahorro_default > 0
        ? String(profile.monto_ahorro_default)
        : '',
    );
  }, [
    profile.modo_ahorro_default,
    profile.porcentaje_ahorro_default,
    profile.monto_ahorro_default,
  ]);

  const handleApplyCustomRule = () => {
    setRuleError(null);
    if (ruleMode === 'porcentaje') {
      const normalized = customPctRaw.trim().replace(',', '.');
      if (!normalized || !/^\d+(\.\d+)?$/.test(normalized)) {
        setRuleError('Ingresa un porcentaje válido entre 0% y 100%.');
        return;
      }
      const pct = Number.parseFloat(normalized);
      if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
        setRuleError('El porcentaje de ahorro debe estar entre 0% y 100%.');
        return;
      }
      updateProfile({
        modo_ahorro_default: 'porcentaje',
        porcentaje_ahorro_default: Math.round(pct),
      });
      setRuleSavedMsg(`Regla aplicada: ${Math.round(pct)}% por cada ingreso.`);
    } else {
      if (customFixedRaw.includes('-')) {
        setRuleError('El monto fijo no puede ser negativo.');
        return;
      }
      const fixedAmount = parseAmountInput(customFixedRaw);
      if (fixedAmount <= 0) {
        setRuleError('Ingresa un monto fijo válido mayor a 0.');
        return;
      }
      updateProfile({
        modo_ahorro_default: 'fijo',
        monto_ahorro_default: fixedAmount,
      });
      setRuleSavedMsg(
        `Regla aplicada: ${formatCurrency(fixedAmount, profile.moneda)} fijos por ingreso.`,
      );
    }
    setTimeout(() => setRuleSavedMsg(null), 2500);
  };

  const handleCreateGoal = () => {
    const target = parseAmountInput(objetivoRaw);
    if (!titulo.trim()) {
      setGoalError('Ingresa un nombre para tu meta.');
      return;
    }
    if (target <= 0) {
      setGoalError('Ingresa un monto objetivo válido mayor a 0.');
      return;
    }
    if (inicialRaw.trim()) {
      if (inicialRaw.includes('-')) {
        setGoalError('El aporte inicial no puede ser negativo.');
        return;
      }
      const initialCheck = parseAmountInput(inicialRaw);
      const isZeroInitial = /^0+(?:[.,]0+)?$/.test(inicialRaw.trim());
      if (initialCheck <= 0 && !isZeroInitial) {
        setGoalError('Ingresa un aporte inicial numérico válido.');
        return;
      }
    }
    const initial = inicialRaw.trim() ? parseAmountInput(inicialRaw) : 0;
    let normalizedLimit: string | undefined;
    if (fechaLimite.trim()) {
      const ymd = parseHumanDateToYmd(fechaLimite.trim());
      if (!ymd) {
        setGoalError('Fecha inválida. Escribe DD/MM/AAAA o AAAA-MM-DD (ej. 01/06/2027).');
        return;
      }
      normalizedLimit = ymd;
    }
    try {
      addSavingsGoal({
        titulo,
        monto_objetivo: target,
        monto_actual: initial,
        fecha_limite: normalizedLimit,
      });
      setTitulo('');
      setObjetivoRaw('');
      setInicialRaw('');
      setFechaLimite('');
      setGoalError(null);
      setGoalModalOpen(false);
    } catch (error) {
      setGoalError(
        error instanceof Error ? error.message : 'No se pudo crear la meta de ahorro.',
      );
    }
  };

  const handleContribute = () => {
    if (!contributeTarget) return;
    const amount = parseAmountInput(aporteRaw);
    const result = contributeToGoal(contributeTarget.id, amount, aporteSource);
    if (!result.ok) {
      setAporteError(result.error ?? 'No se pudo realizar el aporte.');
      return;
    }
    setContributeTarget(null);
    setAporteRaw('');
    setAporteSource('auto');
    setAporteError(null);
  };

  const savingsRateReal =
    summary.total_ingresos > 0
      ? Math.round((summary.saldo_ahorro / summary.total_ingresos) * 100)
      : 0;

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      showsVerticalScrollIndicator={false}
    >
      <View style={styles.headerRow}>
        <View style={{ flex: 1 }}>
          <Text style={styles.title}>Ahorro y Metas</Text>
          <Text style={styles.subtitle}>
            Define qué porcentaje o monto fijo de cada ingreso va para tu ahorro
          </Text>
        </View>
        <PrimaryButton
          label="+ Meta"
          onPress={() => setGoalModalOpen(true)}
          testID="savings-new-goal-btn"
        />
      </View>

      <QashCard elevated style={styles.splitCard}>
        <Text style={styles.cardTitle}>Distribución Ingreso vs. Ahorro</Text>
        <View style={styles.statsRow}>
          <View style={styles.statBox}>
            <Text style={styles.statLabel}>Ingresos Totales</Text>
            <Text style={[styles.statVal, { color: colors.income }]}>
              {formatCurrency(summary.total_ingresos, profile.moneda)}
            </Text>
          </View>
          <View style={styles.statBox}>
            <Text style={styles.statLabel}>Ahorrado ({savingsRateReal}%)</Text>
            <Text style={[styles.statVal, { color: colors.savings }]}>
              {formatCurrency(summary.saldo_ahorro, profile.moneda)}
            </Text>
          </View>
          <View style={styles.statBox}>
            <Text style={styles.statLabel}>Gastado</Text>
            <Text style={[styles.statVal, { color: colors.expense }]}>
              {formatCurrency(summary.total_gastos, profile.moneda)}
            </Text>
          </View>
        </View>

        <View style={styles.reserveExplainerBox}>
          <Text style={styles.reserveExplainerLine}>
            • <Text style={{ fontWeight: '700' }}>Reserva de ahorro libre:</Text>{' '}
            {formatCurrency(fundingOverview.freeReserve, profile.moneda)} (dinero ya ahorrado sin
            asignar a una meta)
          </Text>
          <Text style={styles.reserveExplainerLine}>
            • <Text style={{ fontWeight: '700' }}>Guardado en metas:</Text>{' '}
            {formatCurrency(totalEnMetas, profile.moneda)} ·{' '}
            <Text style={{ fontWeight: '700' }}>Disponible para gastar:</Text>{' '}
            {formatCurrency(summary.saldo_disponible, profile.moneda)}
          </Text>
        </View>

        <Text style={styles.ruleTitle}>
          Regla automática por defecto:{' '}
          {(profile.modo_ahorro_default ?? 'porcentaje') === 'fijo'
            ? `${formatCurrency(profile.monto_ahorro_default ?? 0, profile.moneda)} fijos`
            : `${profile.porcentaje_ahorro_default}%`}
        </Text>

        <View style={styles.pctRow}>
          <Pressable
            onPress={() => {
              setRuleMode('porcentaje');
              setRuleError(null);
            }}
            style={[styles.pctChip, ruleMode === 'porcentaje' && styles.pctChipActive]}
            testID="savings-rule-mode-pct"
          >
            <Text style={[styles.pctText, ruleMode === 'porcentaje' && styles.pctTextActive]}>
              % Porcentaje
            </Text>
          </Pressable>
          <Pressable
            onPress={() => {
              setRuleMode('fijo');
              setRuleError(null);
            }}
            style={[styles.pctChip, ruleMode === 'fijo' && styles.pctChipActive]}
            testID="savings-rule-mode-fixed"
          >
            <Text style={[styles.pctText, ruleMode === 'fijo' && styles.pctTextActive]}>
              $ Monto fijo
            </Text>
          </Pressable>
        </View>

        {ruleMode === 'porcentaje' ? (
          <>
            <View style={styles.pctRow}>
              {[0, 10, 15, 20, 30, 40, 50].map((pct) => {
                const active =
                  (profile.modo_ahorro_default ?? 'porcentaje') === 'porcentaje' &&
                  profile.porcentaje_ahorro_default === pct;
                return (
                  <Pressable
                    key={pct}
                    onPress={() => {
                      setCustomPctRaw(String(pct));
                      setRuleError(null);
                      updateProfile({
                        modo_ahorro_default: 'porcentaje',
                        porcentaje_ahorro_default: pct,
                      });
                    }}
                    style={[styles.pctChip, active && styles.pctChipActive]}
                  >
                    <Text style={[styles.pctText, active && styles.pctTextActive]}>{pct}%</Text>
                  </Pressable>
                );
              })}
            </View>
            <View style={styles.customRuleRow}>
              <TextInput
                value={customPctRaw}
                onChangeText={(val) => {
                  setCustomPctRaw(val);
                  if (ruleError) setRuleError(null);
                }}
                placeholder="Otro % (ej. 25)"
                placeholderTextColor={colors.textMuted}
                keyboardType="numeric"
                maxLength={6}
                style={[styles.input, styles.customRuleInput]}
                testID="savings-custom-pct-input"
              />
              <PrimaryButton
                label="Aplicar %"
                variant="secondary"
                onPress={handleApplyCustomRule}
                testID="savings-apply-rule-btn"
              />
            </View>
          </>
        ) : (
          <View style={styles.customRuleRow}>
            <TextInput
              value={customFixedRaw}
              onChangeText={(val) => {
                setCustomFixedRaw(sanitizePositiveAmountInput(val));
                if (ruleError) setRuleError(null);
              }}
              placeholder="Monto fijo (ej. 100000)"
              placeholderTextColor={colors.textMuted}
              keyboardType="numeric"
              maxLength={18}
              style={[styles.input, styles.customRuleInput]}
              testID="savings-custom-fixed-input"
            />
            <PrimaryButton
              label="Aplicar $"
              variant="secondary"
              onPress={handleApplyCustomRule}
              testID="savings-apply-rule-btn"
            />
          </View>
        )}

        {ruleError && <Text style={styles.errorText}>{ruleError}</Text>}
        {ruleSavedMsg && <Text style={styles.successText}>{ruleSavedMsg}</Text>}
      </QashCard>

      <Text style={styles.sectionTitle}>Tus Metas Financieras</Text>
      {savingsGoals.length === 0 ? (
        <QashCard>
          <EmptyState
            icon="trophy-outline"
            title="Sin metas creadas"
            subtitle="Crea tu primera meta de ahorro para hacer seguimiento visual."
          />
        </QashCard>
      ) : (
        <View style={styles.list}>
          {savingsGoals.map((goal) => {
            const pct = Math.min(
              100,
              Math.round((goal.monto_actual / goal.monto_objetivo) * 100),
            );
            const completed = goal.monto_actual >= goal.monto_objetivo;

            return (
              <QashCard key={goal.id} style={styles.goalCard}>
                <View style={styles.goalHeader}>
                  <View style={styles.goalLeft}>
                    <View style={[styles.goalIcon, { backgroundColor: `${goal.color}22` }]}>
                      <Ionicons
                        name={goal.icono as keyof typeof Ionicons.glyphMap}
                        size={20}
                        color={goal.color}
                      />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.goalTitle}>{goal.titulo}</Text>
                      <Text style={styles.goalMeta}>
                        {formatCurrency(goal.monto_actual, profile.moneda)} de{' '}
                        {formatCurrency(goal.monto_objetivo, profile.moneda)}
                      </Text>
                      {goal.fecha_limite && (
                        <Text style={styles.goalDeadline} numberOfLines={1}>
                          Fecha límite: {formatCalendarYmd(goal.fecha_limite)}
                        </Text>
                      )}
                    </View>
                  </View>
                  {completed ? (
                    <StatusBadge label="Cumplida" tone="success" />
                  ) : (
                    <StatusBadge label={`${pct}%`} tone="info" />
                  )}
                </View>

                <View style={styles.progressTrack}>
                  <View
                    style={[
                      styles.progressFill,
                      {
                        width: `${pct}%`,
                        backgroundColor: completed ? colors.income : goal.color,
                      },
                    ]}
                  />
                </View>

                <View style={styles.goalActions}>
                  <PrimaryButton
                    label="+ Aportar ahorro"
                    variant="secondary"
                    onPress={() => {
                      setContributeTarget(goal);
                      setAporteRaw('');
                      setAporteSource('auto');
                      setAporteError(null);
                    }}
                    style={{ flex: 1 }}
                    testID={`goal-contribute-btn-${goal.id}`}
                  />
                  <Pressable
                    onPress={() => setDeleteGoalTarget(goal)}
                    style={styles.deleteBtn}
                    accessibilityLabel={`Eliminar meta ${goal.titulo}`}
                    testID={`goal-delete-btn-${goal.id}`}
                  >
                    <Ionicons name="trash-outline" size={18} color={colors.textMuted} />
                  </Pressable>
                </View>
              </QashCard>
            );
          })}
        </View>
      )}

      <Modal
        visible={goalModalOpen}
        animationType="slide"
        transparent
        onRequestClose={() => setGoalModalOpen(false)}
      >
        <View style={styles.backdropCenter}>
          <View style={styles.dialog}>
            <Text style={styles.cardTitle}>Nueva Meta de Ahorro</Text>
            <Text style={styles.fieldLabel}>Nombre de tu meta</Text>
            <TextInput
              value={titulo}
              onChangeText={(val) => {
                setTitulo(val);
                if (goalError) setGoalError(null);
              }}
              placeholder="Ej. Fondo de emergencia, Moto..."
              placeholderTextColor={colors.textMuted}
              maxLength={80}
              style={styles.input}
              testID="goal-title-input"
            />
            <Text style={styles.fieldLabel}>¿Cuánto dinero quieres juntar? ({profile.moneda})</Text>
            <TextInput
              value={objetivoRaw}
              onChangeText={(val) => {
                setObjetivoRaw(sanitizePositiveAmountInput(val));
                if (goalError) setGoalError(null);
              }}
              placeholder="Monto objetivo (ej. 1000000)"
              placeholderTextColor={colors.textMuted}
              keyboardType="numeric"
              maxLength={18}
              style={styles.input}
              testID="goal-target-input"
            />
            <Text style={styles.fieldLabel}>Aporte inicial opcional</Text>
            <TextInput
              value={inicialRaw}
              onChangeText={(val) => {
                setInicialRaw(sanitizePositiveAmountInput(val));
                if (goalError) setGoalError(null);
              }}
              placeholder="Aporte inicial opcional (ej. 50000)"
              placeholderTextColor={colors.textMuted}
              keyboardType="numeric"
              maxLength={18}
              style={styles.input}
            />
            <Text style={styles.fieldLabel}>Fecha límite opcional</Text>
            <TextInput
              value={fechaLimite}
              onChangeText={(val) => {
                setFechaLimite(val);
                if (goalError) setGoalError(null);
              }}
              placeholder="DD/MM/AAAA o AAAA-MM-DD (ej. 01/06/2027)"
              placeholderTextColor={colors.textMuted}
              maxLength={16}
              style={styles.input}
              testID="goal-date-input"
            />
            <View style={styles.pctRow}>
              {[
                ['En 3 meses', getRelativeLocalYmd(90)],
                ['En 1 año', getRelativeLocalYmd(365)],
              ].map(([label, ymd]) => (
                <Pressable
                  key={label}
                  onPress={() => {
                    setFechaLimite(ymd);
                    if (goalError) setGoalError(null);
                  }}
                  style={styles.pctChip}
                >
                  <Text style={styles.pctText}>{label}</Text>
                </Pressable>
              ))}
            </View>
            {goalError && <Text style={styles.errorText}>{goalError}</Text>}
            <View style={styles.goalActions}>
              <PrimaryButton
                label="Cancelar"
                variant="secondary"
                onPress={() => setGoalModalOpen(false)}
                style={{ flex: 1 }}
              />
              <PrimaryButton
                label="Crear Meta"
                variant="primary"
                onPress={handleCreateGoal}
                style={{ flex: 1 }}
                testID="goal-save-btn"
              />
            </View>
          </View>
        </View>
      </Modal>

      <Modal
        visible={Boolean(contributeTarget)}
        animationType="fade"
        transparent
        onRequestClose={() => setContributeTarget(null)}
      >
        <View style={styles.backdropCenter}>
          <View style={styles.dialog}>
            <Text style={styles.cardTitle}>Aportar a {contributeTarget?.titulo}</Text>
            <Text style={styles.subtitle}>
              Reserva libre disponible:{' '}
              {formatCurrency(fundingOverview.freeReserve, profile.moneda)} · Saldo disponible:{' '}
              {formatCurrency(fundingOverview.availableBalance, profile.moneda)}
            </Text>
            <View style={styles.pctRow}>
              <Pressable
                onPress={() => {
                  setAporteSource('auto');
                  if (aporteError) setAporteError(null);
                }}
                style={[styles.pctChip, aporteSource === 'auto' && styles.pctChipActive]}
                testID="goal-source-auto"
              >
                <Text style={[styles.pctText, aporteSource === 'auto' && styles.pctTextActive]}>
                  Automático (Reserva primero)
                </Text>
              </Pressable>
              <Pressable
                onPress={() => {
                  setAporteSource('reserve');
                  if (aporteError) setAporteError(null);
                }}
                style={[styles.pctChip, aporteSource === 'reserve' && styles.pctChipActive]}
                testID="goal-source-reserve"
              >
                <Text style={[styles.pctText, aporteSource === 'reserve' && styles.pctTextActive]}>
                  Solo Reserva libre
                </Text>
              </Pressable>
            </View>
            <TextInput
              value={aporteRaw}
              onChangeText={(val) => {
                setAporteRaw(sanitizePositiveAmountInput(val));
                if (aporteError) setAporteError(null);
              }}
              placeholder="Monto a aportar"
              placeholderTextColor={colors.textMuted}
              keyboardType="numeric"
              maxLength={18}
              style={styles.input}
              testID="goal-contribute-input"
            />
            {parseAmountInput(aporteRaw) > 0 && (
              <Text style={styles.subtitle}>
                {aporteSource === 'reserve'
                  ? parseAmountInput(aporteRaw) <= fundingOverview.freeReserve
                    ? `Se tomarán ${formatCurrency(parseAmountInput(aporteRaw), profile.moneda)} únicamente de tu reserva libre (sin tocar tu saldo disponible).`
                    : `Faltan ${formatCurrency(
                        parseAmountInput(aporteRaw) - fundingOverview.freeReserve,
                        profile.moneda,
                      )} en tu reserva libre. Cambia a «Automático» si deseas completar desde tu saldo disponible.`
                  : `Tomará ${formatCurrency(fundingOverview.fromReserve, profile.moneda)} de tu reserva libre y ${formatCurrency(fundingOverview.fromAvailable, profile.moneda)} de tu saldo disponible.`}
              </Text>
            )}
            {aporteError && <Text style={styles.errorText}>{aporteError}</Text>}
            <View style={styles.goalActions}>
              <PrimaryButton
                label="Cancelar"
                variant="secondary"
                onPress={() => setContributeTarget(null)}
                style={{ flex: 1 }}
              />
              <PrimaryButton
                label="Confirmar Aporte"
                variant="primary"
                onPress={handleContribute}
                style={{ flex: 1 }}
                testID="goal-contribute-confirm-btn"
              />
            </View>
          </View>
        </View>
      </Modal>

      <Modal
        visible={Boolean(deleteGoalTarget)}
        animationType="fade"
        transparent
        onRequestClose={() => setDeleteGoalTarget(null)}
      >
        <View style={styles.backdropCenter}>
          <View style={styles.dialog}>
            <Text style={styles.cardTitle}>¿Eliminar meta de ahorro?</Text>
            <Text style={styles.subtitle}>
              Se eliminará la meta "{deleteGoalTarget?.titulo}". Los{' '}
              {formatCurrency(deleteGoalTarget?.monto_actual ?? 0, profile.moneda)} que tenías
              apartados aquí regresarán a tu reserva libre y saldo disponible.
            </Text>
            <View style={styles.goalActions}>
              <PrimaryButton
                label="Cancelar"
                variant="secondary"
                onPress={() => setDeleteGoalTarget(null)}
                style={{ flex: 1 }}
              />
              <PrimaryButton
                label="Eliminar Meta"
                variant="danger"
                onPress={() => {
                  if (deleteGoalTarget) {
                    deleteSavingsGoal(deleteGoalTarget.id);
                    setDeleteGoalTarget(null);
                  }
                }}
                style={{ flex: 1 }}
                testID="goal-delete-confirm-btn"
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
    headerRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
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
    splitCard: {
      gap: spacing.md,
    },
    cardTitle: {
      ...typography.h2,
      color: colors.textPrimary,
    },
    statsRow: {
      flexDirection: 'row',
      gap: spacing.sm,
    },
    statBox: {
      flex: 1,
      backgroundColor: colors.background,
      padding: spacing.sm,
      borderRadius: radii.md,
    },
    statLabel: {
      ...typography.micro,
      color: colors.textMuted,
    },
    statVal: {
      ...typography.h3,
      marginTop: 4,
    },
    ruleTitle: {
      ...typography.caption,
      color: colors.textSecondary,
    },
    pctRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: spacing.sm,
    },
    pctChip: {
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.xs,
      borderRadius: radii.pill,
      borderWidth: 1,
      borderColor: colors.border,
    },
    pctChipActive: {
      backgroundColor: colors.savingsSoft,
      borderColor: colors.savings,
    },
    pctText: {
      ...typography.caption,
      color: colors.textSecondary,
    },
    pctTextActive: {
      color: colors.savings,
      fontWeight: '700',
    },
    customRuleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
    },
    customRuleInput: {
      flex: 1,
    },
    sectionTitle: {
      ...typography.h2,
      color: colors.textPrimary,
      marginTop: spacing.xs,
    },
    list: {
      gap: spacing.md,
    },
    goalCard: {
      gap: spacing.md,
    },
    goalHeader: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'flex-start',
      gap: spacing.sm,
    },
    goalLeft: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.md,
      flex: 1,
    },
    goalIcon: {
      width: 40,
      height: 40,
      borderRadius: 12,
      alignItems: 'center',
      justifyContent: 'center',
    },
    goalTitle: {
      ...typography.h3,
      color: colors.textPrimary,
    },
    goalMeta: {
      ...typography.caption,
      color: colors.textSecondary,
    },
    goalDeadline: {
      ...typography.micro,
      color: colors.textMuted,
      marginTop: 2,
    },
    progressTrack: {
      height: 8,
      backgroundColor: colors.surfaceMuted,
      borderRadius: 4,
      overflow: 'hidden',
    },
    progressFill: {
      height: '100%',
      borderRadius: 4,
    },
    goalActions: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
    },
    deleteBtn: {
      padding: spacing.md,
      borderRadius: radii.md,
      backgroundColor: colors.background,
      borderWidth: 1,
      borderColor: colors.border,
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
      maxWidth: 460,
      alignSelf: 'center',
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
    fieldLabel: {
      ...typography.caption,
      color: colors.textSecondary,
      fontWeight: '600',
    },
    reserveExplainerBox: {
      backgroundColor: colors.background,
      borderRadius: radii.md,
      padding: spacing.sm,
      borderWidth: 1,
      borderColor: colors.borderSoft,
      gap: 4,
    },
    reserveExplainerLine: {
      ...typography.micro,
      color: colors.textSecondary,
    },
    errorText: {
      ...typography.caption,
      color: colors.expense,
    },
    successText: {
      ...typography.caption,
      color: colors.income,
    },
  });
