import React, { useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Svg, { Circle } from 'react-native-svg';
import { radii, spacing, typography, type ThemeColors } from '../../styles/theme';
import { useAppTheme } from '../../styles/useAppTheme';
import type { CategoryBreakdownItem, CurrencyCode } from '../../types/models';
import { formatCurrency } from '../../utils/formatters';

interface CategoryDonutChartProps {
  items: CategoryBreakdownItem[];
  totalSpent: number;
  currency: CurrencyCode;
}

export const CategoryDonutChart: React.FC<CategoryDonutChartProps> = ({
  items,
  totalSpent,
  currency,
}) => {
  const { colors } = useAppTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const size = 148;
  const strokeWidth = 18;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;

  const selected = items.find((i) => i.categoria.id === selectedId) ?? null;

  let cumulativeFraction = 0;

  return (
    <View style={styles.wrapper}>
      <View style={styles.chartRow}>
        <View style={styles.svgContainer}>
          <Svg width={size} height={size}>
            <Circle
              cx={size / 2}
              cy={size / 2}
              r={radius}
              stroke={colors.surfaceMuted}
              strokeWidth={strokeWidth}
              fill="none"
            />
            {items.map((item) => {
              const fraction = totalSpent > 0 ? item.total / totalSpent : 0;
              const dashLength = Math.max(0, fraction * circumference);
              const dashOffset = (0.25 - cumulativeFraction) * circumference;
              cumulativeFraction += fraction;
              const isSelected = selectedId === item.categoria.id;

              return (
                <Circle
                  key={item.categoria.id}
                  cx={size / 2}
                  cy={size / 2}
                  r={radius}
                  stroke={item.categoria.color}
                  strokeWidth={isSelected ? strokeWidth + 4 : strokeWidth}
                  strokeDasharray={`${dashLength} ${circumference}`}
                  strokeDashoffset={dashOffset}
                  strokeLinecap="butt"
                  fill="none"
                />
              );
            })}
          </Svg>
          <View style={styles.centerLabel}>
            <Text style={styles.centerCaption}>
              {selected ? selected.categoria.nombre : 'Total gastado'}
            </Text>
            <Text style={styles.centerAmount} numberOfLines={1}>
              {formatCurrency(selected ? selected.total : totalSpent, currency)}
            </Text>
            {selected && <Text style={styles.centerPct}>{selected.porcentaje}%</Text>}
          </View>
        </View>

        <View style={styles.legendList}>
          {items.map((item) => {
            const isActive = selectedId === item.categoria.id;
            return (
              <Pressable
                key={item.categoria.id}
                onPress={() =>
                  setSelectedId((prev) => (prev === item.categoria.id ? null : item.categoria.id))
                }
                style={[styles.legendRow, isActive && styles.legendRowActive]}
              >
                <View style={[styles.dot, { backgroundColor: item.categoria.color }]} />
                <View style={styles.legendTextWrap}>
                  <Text style={styles.legendName} numberOfLines={1}>
                    {item.categoria.nombre}
                  </Text>
                  <View style={styles.barTrack}>
                    <View
                      style={[
                        styles.barFill,
                        {
                          width: `${Math.min(100, Math.max(4, item.porcentaje))}%`,
                          backgroundColor: item.categoria.color,
                        },
                      ]}
                    />
                  </View>
                </View>
                <Text style={styles.legendPct}>{item.porcentaje}%</Text>
              </Pressable>
            );
          })}
        </View>
      </View>
    </View>
  );
};

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    wrapper: {
      gap: spacing.md,
    },
    chartRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.lg,
      flexWrap: 'wrap',
    },
    svgContainer: {
      width: 148,
      height: 148,
      alignItems: 'center',
      justifyContent: 'center',
    },
    centerLabel: {
      position: 'absolute',
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: spacing.md,
    },
    centerCaption: {
      ...typography.micro,
      color: colors.textSecondary,
      textAlign: 'center',
    },
    centerAmount: {
      ...typography.h3,
      color: colors.textPrimary,
      fontWeight: '700',
    },
    centerPct: {
      ...typography.micro,
      color: colors.accent,
    },
    legendList: {
      flex: 1,
      minWidth: 160,
      gap: spacing.sm,
    },
    legendRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      paddingVertical: spacing.xs,
      paddingHorizontal: spacing.sm,
      borderRadius: radii.sm,
    },
    legendRowActive: {
      backgroundColor: colors.surfaceMuted,
    },
    dot: {
      width: 10,
      height: 10,
      borderRadius: 5,
    },
    legendTextWrap: {
      flex: 1,
      gap: 4,
    },
    legendName: {
      ...typography.caption,
      color: colors.textPrimary,
    },
    barTrack: {
      height: 4,
      backgroundColor: colors.surfaceMuted,
      borderRadius: 2,
      overflow: 'hidden',
    },
    barFill: {
      height: '100%',
      borderRadius: 2,
    },
    legendPct: {
      ...typography.caption,
      color: colors.textSecondary,
      fontWeight: '700',
      minWidth: 34,
      textAlign: 'right',
    },
  });
