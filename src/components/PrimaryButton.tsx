import React from 'react';
import { Pressable, Text, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';
import { radii, spacing, typography } from '../styles/theme';
import { useAppTheme } from '../styles/useAppTheme';

interface PrimaryButtonProps {
  label: string;
  onPress: () => void;
  variant?: 'primary' | 'secondary' | 'danger' | 'ghost';
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

export const PrimaryButton: React.FC<PrimaryButtonProps> = ({
  label,
  onPress,
  variant = 'primary',
  disabled = false,
  style,
  testID,
}) => {
  const { colors } = useAppTheme();

  const variantBox: Record<NonNullable<PrimaryButtonProps['variant']>, ViewStyle> = {
    primary: { backgroundColor: colors.primary },
    secondary: {
      backgroundColor: colors.surfaceMuted,
      borderWidth: 1,
      borderColor: colors.border,
    },
    danger: {
      backgroundColor: colors.expenseSoft,
      borderWidth: 1,
      borderColor: colors.expense,
    },
    ghost: { backgroundColor: 'transparent' },
  };

  const variantText: Record<NonNullable<PrimaryButtonProps['variant']>, TextStyle> = {
    primary: { color: colors.textInverse, fontWeight: '700' },
    secondary: { color: colors.textPrimary },
    danger: { color: colors.expense },
    ghost: { color: colors.textSecondary },
  };

  return (
    <Pressable
      testID={testID}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        {
          borderRadius: radii.md,
          paddingVertical: spacing.md,
          paddingHorizontal: spacing.lg,
          alignItems: 'center',
          justifyContent: 'center',
        },
        variantBox[variant],
        pressed && !disabled && { opacity: 0.85 },
        disabled && { opacity: 0.45 },
        style,
      ]}
    >
      <Text
        numberOfLines={1}
        adjustsFontSizeToFit
        minimumFontScale={0.85}
        style={[typography.h3, variantText[variant]]}
      >
        {label}
      </Text>
    </Pressable>
  );
};
