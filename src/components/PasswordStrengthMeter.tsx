import { Ionicons } from '@expo/vector-icons';
import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { radii, spacing, typography, type ThemeColors } from '../styles/theme';
import { useAppTheme } from '../styles/useAppTheme';
import { evaluatePasswordStrength } from '../utils/pinSecurity';

interface PasswordStrengthMeterProps {
  password: string;
}

export const PasswordStrengthMeter: React.FC<PasswordStrengthMeterProps> = ({ password }) => {
  const { colors } = useAppTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const strength = useMemo(() => evaluatePasswordStrength(password), [password]);

  const barColor = useMemo(() => {
    switch (strength.score) {
      case 0:
      case 1:
        return colors.expense;
      case 2:
        return colors.warning;
      case 3:
        return colors.primary;
      case 4:
        return colors.accent;
    }
  }, [colors, strength.score]);

  const requirements = [
    { key: 'len', label: '8+ caracteres', ok: strength.checks.minLength },
    { key: 'let', label: 'Letras', ok: strength.checks.hasLetters },
    { key: 'num', label: 'Números', ok: strength.checks.hasNumbers },
    { key: 'sym', label: 'Símbolo único (!@#)', ok: strength.checks.hasUniqueSymbol },
    { key: 'pat', label: 'Sin palabras obvias', ok: strength.checks.noWeakPattern },
  ];

  return (
    <View style={styles.container} testID="password-strength-meter">
      <View style={styles.headerRow}>
        <Text style={styles.title}>Seguridad de la contraseña</Text>
        <Text style={[styles.levelLabel, { color: barColor }]} testID="password-strength-label">
          {strength.label}
        </Text>
      </View>

      <View style={styles.track}>
        <View
          style={[
            styles.fill,
            {
              width: `${strength.percent}%`,
              backgroundColor: barColor,
            },
          ]}
        />
      </View>

      <View style={styles.checksGrid}>
        {requirements.map((item) => (
          <View key={item.key} style={styles.checkItem}>
            <Ionicons
              name={item.ok ? 'checkmark-circle' : 'ellipse-outline'}
              size={14}
              color={item.ok ? colors.income : colors.textMuted}
            />
            <Text style={[styles.checkText, item.ok && { color: colors.textPrimary }]}>
              {item.label}
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
};

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    container: {
      backgroundColor: colors.surfaceMuted,
      borderRadius: radii.md,
      padding: spacing.md,
      gap: spacing.sm,
      borderWidth: 1,
      borderColor: colors.borderSoft,
    },
    headerRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
    },
    title: {
      ...typography.caption,
      color: colors.textSecondary,
    },
    levelLabel: {
      ...typography.caption,
      fontWeight: '700',
    },
    track: {
      height: 8,
      width: '100%',
      backgroundColor: colors.borderSoft,
      borderRadius: radii.pill,
      overflow: 'hidden',
    },
    fill: {
      height: '100%',
      borderRadius: radii.pill,
    },
    checksGrid: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: spacing.sm,
    },
    checkItem: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
    },
    checkText: {
      ...typography.micro,
      color: colors.textMuted,
    },
  });
