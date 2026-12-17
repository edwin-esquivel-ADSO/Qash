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
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { PrimaryButton } from '../../components/PrimaryButton';
import { useQash } from '../../context/QashProvider';
import { radii, spacing, typography, type ThemeColors } from '../../styles/theme';
import { useAppTheme } from '../../styles/useAppTheme';
import type { SavingsRuleMode, Transaction, TransactionType } from '../../types/models';
import {
  formatCalendarYmd,
  formatCurrency,
  formatLocalYmd,
  formatShortDate,
  getRelativeLocalYmd,
  parseAmountInput,
  parseHumanDateToYmd,
  parseStrictDateInput,
  sanitizePositiveAmountInput,
} from '../../utils/formatters';

interface QuickTransactionModalProps {
  visible: boolean;
  initialType?: TransactionType;
  editingTransaction?: Transaction | null;
  onClose: () => void;
}

export const QuickTransactionModal: React.FC<QuickTransactionModalProps> = ({
  visible,
  initialType = 'gasto',
  editingTransaction = null,
  onClose,
}) => {
  const { categories, profile, summary, addTransaction, updateTransaction } = useQash();
  const { colors } = useAppTheme();
  const insets = useSafeAreaInsets();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const [tipo, setTipo] = useState<TransactionType>(initialType);
  const [montoRaw, setMontoRaw] = useState('');
  const [descripcion, setDescripcion] = useState('');
  const [ubicacion, setUbicacion] = useState('');
  const [categoriaId, setCategoriaId] = useState('');
  const [fechaIso, setFechaIso] = useState(() => new Date().toISOString());
  const [dateInput, setDateInput] = useState(() => formatCalendarYmd(formatLocalYmd(new Date())));
  const [editingDate, setEditingDate] = useState(false);
  const [negativeStrippedNotice, setNegativeStrippedNotice] = useState(false);

  const [savingsMode, setSavingsMode] = useState<SavingsRuleMode>(
    profile.modo_ahorro_default ?? 'porcentaje',
  );
  const [savingsPercentRaw, setSavingsPercentRaw] = useState(
    String(profile.porcentaje_ahorro_default),
  );
  const [savingsFixedRaw, setSavingsFixedRaw] = useState(
    profile.monto_ahorro_default ? String(profile.monto_ahorro_default) : '',
  );
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const filteredCategories = useMemo(
    () => categories.filter((c) => c.tipo === tipo),
    [categories, tipo],
  );

  useEffect(() => {
    if (visible) {
      if (editingTransaction) {
        setTipo(editingTransaction.tipo);
        setMontoRaw(String(editingTransaction.monto));
        setDescripcion(editingTransaction.descripcion);
        setUbicacion(editingTransaction.ubicacion ?? '');
        setCategoriaId(editingTransaction.categoria_id);
        setFechaIso(editingTransaction.fecha_registro);
        setDateInput(
          formatCalendarYmd(formatLocalYmd(new Date(editingTransaction.fecha_registro))),
        );
        setEditingDate(false);
        setNegativeStrippedNotice(false);
        const existingSavings = editingTransaction.ahorro_asignado ?? 0;
        if (existingSavings > 0) {
          setSavingsMode('fijo');
          setSavingsFixedRaw(String(existingSavings));
        } else {
          setSavingsMode('porcentaje');
          setSavingsPercentRaw('0');
          setSavingsFixedRaw('');
        }
        setErrorMsg(null);
      } else {
        setTipo(initialType);
        setMontoRaw('');
        setDescripcion('');
        setUbicacion('');
        const nowDate = new Date();
        setFechaIso(nowDate.toISOString());
        setDateInput(formatCalendarYmd(formatLocalYmd(nowDate)));
        setEditingDate(false);
        setNegativeStrippedNotice(false);
        setSavingsMode(profile.modo_ahorro_default ?? 'porcentaje');
        setSavingsPercentRaw(String(profile.porcentaje_ahorro_default));
        setSavingsFixedRaw(
          profile.monto_ahorro_default && profile.monto_ahorro_default > 0
            ? String(profile.monto_ahorro_default)
            : '',
        );
        setErrorMsg(null);
      }
    }
  }, [
    visible,
    editingTransaction,
    initialType,
    profile.porcentaje_ahorro_default,
    profile.modo_ahorro_default,
    profile.monto_ahorro_default,
  ]);

  useEffect(() => {
    if (filteredCategories.length > 0 && !filteredCategories.some((c) => c.id === categoriaId)) {
      setCategoriaId(filteredCategories[0].id);
    }
  }, [filteredCategories, categoriaId, tipo]);

  const parsedAmount = parseAmountInput(montoRaw);
  const normalizedPercentRaw = savingsPercentRaw.trim().replace(',', '.');
  const isPercentSyntaxValid =
    normalizedPercentRaw === '' || /^\d+(?:\.\d+)?$/.test(normalizedPercentRaw);
  const parsedPercentNum = isPercentSyntaxValid ? Number.parseFloat(normalizedPercentRaw) : NaN;
  const validPercent =
    normalizedPercentRaw === ''
      ? 0
      : Number.isFinite(parsedPercentNum) && parsedPercentNum >= 0 && parsedPercentNum <= 100
        ? parsedPercentNum
        : null;
  const trimmedFixedSavings = savingsFixedRaw.trim();
  const parsedFixedSavings = trimmedFixedSavings === '' ? 0 : parseAmountInput(trimmedFixedSavings);
  const isFixedSavingsZero = /^0+(?:[.,]0+)?$/.test(trimmedFixedSavings);

  const savingsAmount =
    tipo === 'ingreso'
      ? savingsMode === 'fijo'
        ? Math.min(parsedAmount, parsedFixedSavings)
        : Math.round((parsedAmount * (validPercent ?? 0)) / 100)
      : 0;
  const availableNet = Math.max(0, parsedAmount - savingsAmount);

  const handleSave = () => {
    if (parsedAmount <= 0) {
      setErrorMsg('Ingresa un monto válido mayor a 0.');
      return;
    }
    if (!categoriaId) {
      setErrorMsg('Selecciona una categoría.');
      return;
    }

    let validDateIso: string | null = null;
    const baseStrict = parseStrictDateInput(fechaIso);
    const baseYmd = baseStrict ? formatLocalYmd(new Date(baseStrict)) : null;
    const typedYmd = parseHumanDateToYmd(dateInput);
    if (typedYmd && baseYmd && typedYmd === baseYmd) {
      validDateIso = baseStrict;
    } else {
      validDateIso = parseStrictDateInput(dateInput);
    }
    if (!validDateIso) {
      setErrorMsg('Fecha inválida. Escribe DD/MM/AAAA (ej. 15/12/2026) o usa los accesos rápidos.');
      return;
    }

    if (tipo === 'ingreso') {
      if (savingsMode === 'porcentaje') {
        if (validPercent === null) {
          setErrorMsg('El porcentaje de ahorro debe estar entre 0% y 100%.');
          return;
        }
      } else {
        if (trimmedFixedSavings !== '' && savingsFixedRaw.includes('-')) {
          setErrorMsg('El monto fijo de ahorro no puede ser negativo.');
          return;
        }
        if (trimmedFixedSavings !== '' && !isFixedSavingsZero && parsedFixedSavings <= 0) {
          setErrorMsg('Ingresa un monto fijo numérico válido mayor o igual a 0.');
          return;
        }
        if (parsedFixedSavings > parsedAmount) {
          setErrorMsg('El monto fijo de ahorro no puede superar el ingreso total.');
          return;
        }
      }
    }

    try {
      const payload = {
        categoria_id: categoriaId,
        monto: parsedAmount,
        tipo,
        descripcion:
          descripcion.trim() || (tipo === 'gasto' ? 'Gasto rápido' : 'Ingreso registrado'),
        ubicacion: ubicacion.trim() || undefined,
        fecha_registro: validDateIso,
        origen: editingTransaction?.origen ?? ('manual' as const),
        ahorro_asignado: tipo === 'ingreso' ? savingsAmount : undefined,
      };
      if (editingTransaction) {
        updateTransaction(editingTransaction.id, payload);
      } else {
        addTransaction(payload);
      }
      onClose();
    } catch (error) {
      setErrorMsg(
        error instanceof Error ? error.message : 'No se pudo guardar el movimiento.',
      );
    }
  };

  const baselineAvailableForExpense =
    editingTransaction && editingTransaction.tipo === 'gasto'
      ? summary.saldo_disponible + editingTransaction.monto
      : summary.saldo_disponible;
  const showsOverdraftWarning =
    tipo === 'gasto' && parsedAmount > 0 && parsedAmount > baselineAvailableForExpense;

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View
          style={[
            styles.sheet,
            { paddingBottom: Math.max(spacing.xl, insets.bottom + spacing.md) },
          ]}
        >
          <View style={styles.sheetHeader}>
            <Text style={styles.sheetTitle}>
              {editingTransaction ? 'Editar Movimiento' : 'Registro Rápido'}
            </Text>
            <Pressable onPress={onClose} accessibilityLabel="Cerrar modal">
              <Ionicons name="close" size={24} color={colors.textSecondary} />
            </Pressable>
          </View>

          <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.formBody}>
            <View style={styles.segmentRow}>
              <Pressable
                onPress={() => setTipo('gasto')}
                style={[styles.segmentBtn, tipo === 'gasto' && styles.segmentExpense]}
                testID="modal-type-expense"
              >
                <Text style={[styles.segmentText, tipo === 'gasto' && styles.segmentTextActive]}>
                  Gasto
                </Text>
              </Pressable>
              <Pressable
                onPress={() => setTipo('ingreso')}
                style={[styles.segmentBtn, tipo === 'ingreso' && styles.segmentIncome]}
                testID="modal-type-income"
              >
                <Text style={[styles.segmentText, tipo === 'ingreso' && styles.segmentTextActive]}>
                  Ingreso
                </Text>
              </Pressable>
            </View>

            <Text style={styles.fieldLabel}>Monto ({profile.moneda})</Text>
            <TextInput
              value={montoRaw}
              onChangeText={(val) => {
                setNegativeStrippedNotice(val.includes('-'));
                setMontoRaw(sanitizePositiveAmountInput(val));
                if (errorMsg) setErrorMsg(null);
              }}
              placeholder="Ej. 25000"
              placeholderTextColor={colors.textMuted}
              keyboardType="numeric"
              maxLength={18}
              style={styles.amountInput}
              testID="quick-amount-input"
            />
            {negativeStrippedNotice && (
              <Text style={styles.formattedPreview}>
                Nota: escribe el monto sin signo «-»; la app lo descuenta automáticamente en Gasto.
              </Text>
            )}
            {parsedAmount > 0 && (
              <Text style={styles.formattedPreview}>
                Valor: {formatCurrency(parsedAmount, profile.moneda)}
              </Text>
            )}
            {showsOverdraftWarning && (
              <Text style={styles.overdraftHint} testID="quick-overdraft-warning">
                Aviso: este gasto supera tu saldo disponible actual (
                {formatCurrency(baselineAvailableForExpense, profile.moneda)}). Tu saldo quedará en
                negativo.
              </Text>
            )}

            <Text style={styles.fieldLabel}>¿En qué?</Text>
            <View style={styles.catGrid}>
              {filteredCategories.map((cat) => {
                const active = categoriaId === cat.id;
                return (
                  <Pressable
                    key={cat.id}
                    onPress={() => setCategoriaId(cat.id)}
                    style={[
                      styles.catPill,
                      active && { borderColor: cat.color, backgroundColor: colors.surfaceMuted },
                    ]}
                  >
                    <Ionicons
                      name={cat.icono as keyof typeof Ionicons.glyphMap}
                      size={16}
                      color={cat.color}
                    />
                    <Text style={styles.catPillText}>{cat.nombre}</Text>
                  </Pressable>
                );
              })}
            </View>

            <Text style={styles.fieldLabel}>Descripción / Concepto (Opcional)</Text>
            <TextInput
              value={descripcion}
              onChangeText={setDescripcion}
              placeholder={tipo === 'gasto' ? 'Ej. Almuerzo, pasajes...' : 'Ej. Pago proyecto...'}
              placeholderTextColor={colors.textMuted}
              maxLength={120}
              style={styles.input}
              testID="quick-desc-input"
            />

            <Text style={styles.fieldLabel}>Dónde (Opcional)</Text>
            <TextInput
              value={ubicacion}
              onChangeText={setUbicacion}
              placeholder="Ej. D1, Supermercado, SENA, Nequi..."
              placeholderTextColor={colors.textMuted}
              maxLength={80}
              style={styles.input}
              testID="quick-location-input"
            />

            <View style={styles.dateRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.fieldLabel}>Fecha del movimiento</Text>
                {editingDate ? (
                  <View style={{ gap: spacing.xs }}>
                    <TextInput
                      value={dateInput}
                      onChangeText={(val) => {
                        setDateInput(val);
                        const strict = parseStrictDateInput(val);
                        if (strict) setFechaIso(strict);
                        if (errorMsg) setErrorMsg(null);
                      }}
                      placeholder="DD/MM/AAAA o AAAA-MM-DD (ej. 15/12/2026)"
                      placeholderTextColor={colors.textMuted}
                      maxLength={32}
                      style={styles.input}
                      testID="quick-date-input"
                    />
                    <View style={styles.pctRow}>
                      {[
                        ['Hoy', getRelativeLocalYmd(0)],
                        ['Ayer', getRelativeLocalYmd(-1)],
                        ['Hace 7 días', getRelativeLocalYmd(-7)],
                      ].map(([label, ymd]) => (
                        <Pressable
                          key={label}
                          onPress={() => {
                            const strict = parseStrictDateInput(ymd);
                            if (strict) {
                              setFechaIso(strict);
                              setDateInput(formatCalendarYmd(ymd));
                            }
                            if (errorMsg) setErrorMsg(null);
                          }}
                          style={styles.pctChip}
                        >
                          <Text style={styles.pctText}>{label}</Text>
                        </Pressable>
                      ))}
                    </View>
                  </View>
                ) : (
                  <Text style={styles.autoDateValue}>{formatShortDate(fechaIso)}</Text>
                )}
              </View>
              <Pressable
                onPress={() => setEditingDate((prev) => !prev)}
                testID="quick-date-toggle"
              >
                <Text style={styles.editLink}>{editingDate ? 'Listo' : 'Cambiar'}</Text>
              </Pressable>
            </View>

            {tipo === 'ingreso' && (
              <View style={styles.savingsBox}>
                <Text style={styles.fieldLabel}>Distribución a Ahorro</Text>
                <View style={styles.pctRow}>
                  <Pressable
                    onPress={() => setSavingsMode('porcentaje')}
                    style={[styles.pctChip, savingsMode === 'porcentaje' && styles.pctChipActive]}
                    testID="quick-savings-mode-pct"
                  >
                    <Text
                      style={[
                        styles.pctText,
                        savingsMode === 'porcentaje' && styles.pctTextActive,
                      ]}
                    >
                      % Porcentaje
                    </Text>
                  </Pressable>
                  <Pressable
                    onPress={() => setSavingsMode('fijo')}
                    style={[styles.pctChip, savingsMode === 'fijo' && styles.pctChipActive]}
                    testID="quick-savings-mode-fixed"
                  >
                    <Text
                      style={[styles.pctText, savingsMode === 'fijo' && styles.pctTextActive]}
                    >
                      $ Monto fijo
                    </Text>
                  </Pressable>
                </View>

                {savingsMode === 'porcentaje' ? (
                  <>
                    <View style={styles.pctRow}>
                      {[0, 10, 20, 30, 50].map((pct) => (
                        <Pressable
                          key={pct}
                          onPress={() => {
                            setSavingsPercentRaw(String(pct));
                            if (errorMsg) setErrorMsg(null);
                          }}
                          style={[
                            styles.pctChip,
                            validPercent === pct && styles.pctChipActive,
                          ]}
                        >
                          <Text
                            style={[
                              styles.pctText,
                              validPercent === pct && styles.pctTextActive,
                            ]}
                          >
                            {pct}%
                          </Text>
                        </Pressable>
                      ))}
                    </View>
                    <TextInput
                      value={savingsPercentRaw}
                      onChangeText={(val) => {
                        setSavingsPercentRaw(val);
                        if (errorMsg) setErrorMsg(null);
                      }}
                      placeholder="Porcentaje personalizado (0 - 100)"
                      placeholderTextColor={colors.textMuted}
                      keyboardType="numeric"
                      maxLength={6}
                      style={styles.input}
                      testID="quick-savings-custom-pct"
                    />
                  </>
                ) : (
                  <TextInput
                    value={savingsFixedRaw}
                    onChangeText={(val) => {
                      setSavingsFixedRaw(val);
                      if (errorMsg) setErrorMsg(null);
                    }}
                    placeholder="Monto fijo a ahorrar (ej. 50000)"
                    placeholderTextColor={colors.textMuted}
                    keyboardType="numeric"
                    maxLength={18}
                    style={styles.input}
                    testID="quick-savings-custom-fixed"
                  />
                )}

                <View style={styles.splitPreview}>
                  <Text style={styles.splitLine}>
                    Ahorro ({savingsMode === 'porcentaje' ? `${validPercent ?? 0}%` : 'Fijo'}):{' '}
                    <Text style={{ color: colors.savings, fontWeight: '700' }}>
                      {formatCurrency(savingsAmount, profile.moneda)}
                    </Text>
                  </Text>
                  <Text style={styles.splitLine}>
                    Disponible:{' '}
                    <Text style={{ color: colors.primary, fontWeight: '700' }}>
                      {formatCurrency(availableNet, profile.moneda)}
                    </Text>
                  </Text>
                </View>
              </View>
            )}

            {errorMsg && <Text style={styles.errorText}>{errorMsg}</Text>}
          </ScrollView>

          <View style={styles.footerBtns}>
            <PrimaryButton label="Cancelar" variant="secondary" onPress={onClose} style={{ flex: 1 }} />
            <PrimaryButton
              label={
                editingTransaction
                  ? 'Guardar Cambios'
                  : tipo === 'gasto'
                    ? 'Guardar Gasto'
                    : 'Guardar Ingreso'
              }
              variant="primary"
              onPress={handleSave}
              style={{ flex: 1 }}
              testID="quick-save-btn"
            />
          </View>
        </View>
      </View>
    </Modal>
  );
};

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    backdrop: {
      flex: 1,
      backgroundColor: colors.backdrop,
      justifyContent: 'flex-end',
    },
    sheet: {
      backgroundColor: colors.surface,
      borderTopLeftRadius: radii.xl,
      borderTopRightRadius: radii.xl,
      paddingHorizontal: spacing.lg,
      paddingTop: spacing.lg,
      maxHeight: '90%',
      width: '100%',
      maxWidth: 680,
      alignSelf: 'center',
      borderTopWidth: 1,
      borderColor: colors.border,
    },
    sheetHeader: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      marginBottom: spacing.md,
    },
    sheetTitle: {
      ...typography.h2,
      color: colors.textPrimary,
    },
    formBody: {
      gap: spacing.md,
      paddingBottom: spacing.md,
    },
    segmentRow: {
      flexDirection: 'row',
      backgroundColor: colors.background,
      borderRadius: radii.md,
      padding: 4,
      gap: 4,
    },
    segmentBtn: {
      flex: 1,
      paddingVertical: spacing.sm,
      borderRadius: radii.sm,
      alignItems: 'center',
    },
    segmentExpense: {
      backgroundColor: colors.expenseSoft,
      borderWidth: 1,
      borderColor: colors.expense,
    },
    segmentIncome: {
      backgroundColor: colors.incomeSoft,
      borderWidth: 1,
      borderColor: colors.income,
    },
    segmentText: {
      ...typography.h3,
      color: colors.textSecondary,
    },
    segmentTextActive: {
      color: colors.textPrimary,
    },
    fieldLabel: {
      ...typography.caption,
      color: colors.textSecondary,
    },
    amountInput: {
      backgroundColor: colors.background,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: radii.md,
      padding: spacing.md,
      color: colors.textPrimary,
      fontSize: 22,
      fontWeight: '700',
    },
    formattedPreview: {
      ...typography.caption,
      color: colors.primary,
      fontWeight: '700',
    },
    overdraftHint: {
      ...typography.caption,
      color: colors.warning,
      backgroundColor: colors.warningSoft,
      padding: spacing.sm,
      borderRadius: radii.sm,
      fontWeight: '600',
    },
    catGrid: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: spacing.sm,
    },
    catPill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
      borderRadius: radii.pill,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.background,
    },
    catPillText: {
      ...typography.caption,
      color: colors.textPrimary,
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
    dateRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.md,
      backgroundColor: colors.background,
      padding: spacing.md,
      borderRadius: radii.md,
      borderWidth: 1,
      borderColor: colors.borderSoft,
    },
    autoDateValue: {
      ...typography.h3,
      color: colors.textPrimary,
      marginTop: 2,
    },
    editLink: {
      ...typography.caption,
      color: colors.accent,
      fontWeight: '700',
    },
    savingsBox: {
      backgroundColor: colors.background,
      borderRadius: radii.md,
      padding: spacing.md,
      gap: spacing.sm,
      borderWidth: 1,
      borderColor: colors.borderSoft,
    },
    pctRow: {
      flexDirection: 'row',
      gap: spacing.sm,
      flexWrap: 'wrap',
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
    splitPreview: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      flexWrap: 'wrap',
      gap: spacing.sm,
    },
    splitLine: {
      ...typography.caption,
      color: colors.textSecondary,
    },
    errorText: {
      ...typography.caption,
      color: colors.expense,
      fontWeight: '600',
    },
    footerBtns: {
      flexDirection: 'row',
      gap: spacing.md,
      paddingTop: spacing.md,
      borderTopWidth: 1,
      borderTopColor: colors.borderSoft,
    },
  });
