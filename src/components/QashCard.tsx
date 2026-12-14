import React from 'react';
import { Platform, View, type StyleProp, type ViewStyle } from 'react-native';
import { radii, spacing } from '../styles/theme';
import { useAppTheme } from '../styles/useAppTheme';

interface QashCardProps {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  elevated?: boolean;
  testID?: string;
}

export const QashCard: React.FC<QashCardProps> = ({
  children,
  style,
  elevated = false,
  testID,
}) => {
  const { colors, isDark } = useAppTheme();

  const dynamicStyle: ViewStyle = {
    backgroundColor: elevated ? colors.surfaceElevated : colors.surface,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: elevated ? colors.border : colors.borderSoft,
    padding: spacing.lg,
    ...(isDark
      ? {}
      : Platform.select({
          web: { boxShadow: elevated ? '0 8px 24px rgba(15,23,42,0.08)' : '0 2px 10px rgba(15,23,42,0.04)' } as ViewStyle,
          default: {
            shadowColor: colors.shadowColor,
            shadowOpacity: elevated ? 0.08 : 0.04,
            shadowRadius: elevated ? 12 : 6,
            shadowOffset: { width: 0, height: 3 },
            elevation: elevated ? 4 : 1,
          },
        })),
  };

  return (
    <View style={[dynamicStyle, style]} testID={testID}>
      {children}
    </View>
  );
};
