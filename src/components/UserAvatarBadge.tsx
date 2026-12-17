import { Ionicons } from '@expo/vector-icons';
import React from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';
import { useAppTheme } from '../styles/useAppTheme';
import { isValidAvatarDataUri, isValidAvatarIcon } from '../utils/avatarHelper';

interface UserAvatarBadgeProps {
  name: string;
  imageUri?: string;
  iconName?: string;
  size?: number;
}

export const UserAvatarBadge: React.FC<UserAvatarBadgeProps> = ({
  name,
  imageUri,
  iconName,
  size = 42,
}) => {
  const { colors } = useAppTheme();
  const radius = size / 2;

  if (imageUri && isValidAvatarDataUri(imageUri)) {
    return (
      <Image
        source={{ uri: imageUri.trim() }}
        style={{
          width: size,
          height: size,
          borderRadius: radius,
          borderWidth: 1.5,
          borderColor: colors.primary,
          backgroundColor: colors.surfaceMuted,
        }}
        resizeMode="cover"
        testID="user-avatar-image"
      />
    );
  }

  if (isValidAvatarIcon(iconName)) {
    return (
      <View
        style={[
          styles.circle,
          {
            width: size,
            height: size,
            borderRadius: radius,
            backgroundColor: colors.primarySoft,
            borderColor: colors.borderSoft,
          },
        ]}
        testID="user-avatar-icon"
      >
        <Ionicons name={iconName} size={Math.round(size * 0.52)} color={colors.primary} />
      </View>
    );
  }

  const initial = name.trim().charAt(0).toUpperCase() || 'Q';
  return (
    <View
      style={[
        styles.circle,
        {
          width: size,
          height: size,
          borderRadius: radius,
          backgroundColor: colors.primarySoft,
          borderColor: colors.borderSoft,
        },
      ]}
      testID="user-avatar-initial"
    >
      <Text
        style={{
          fontSize: Math.round(size * 0.42),
          fontWeight: '700',
          color: colors.primary,
        }}
      >
        {initial}
      </Text>
    </View>
  );
};

const styles = StyleSheet.create({
  circle: {
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
  },
});
