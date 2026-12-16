import { Ionicons } from '@expo/vector-icons';
import { StatusBar } from 'expo-status-bar';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useQash } from '../context/QashProvider';
import { AccountSwitcherView } from '../modules/auth/AccountSwitcherView';
import { PinLockOverlay } from '../modules/auth/PinLockOverlay';
import { ProfileScreen } from '../modules/auth/ProfileScreen';
import { DashboardScreen } from '../modules/dashboard/DashboardScreen';
import { HistoryScreen } from '../modules/expenses/HistoryScreen';
import { QuickTransactionModal } from '../modules/expenses/QuickTransactionModal';
import { LoansScreen } from '../modules/loans/LoansScreen';
import { SavingsScreen } from '../modules/savings/SavingsScreen';
import { spacing, typography, type ThemeColors } from '../styles/theme';
import { useAppTheme } from '../styles/useAppTheme';
import type { TransactionType } from '../types/models';

export type RootTab = 'dashboard' | 'history' | 'loans' | 'savings' | 'profile';

const LEFT_TABS: Array<{
  key: RootTab;
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
  activeIcon: keyof typeof Ionicons.glyphMap;
}> = [
  { key: 'dashboard', label: 'Inicio', icon: 'home-outline', activeIcon: 'home' },
  { key: 'history', label: 'Historial', icon: 'receipt-outline', activeIcon: 'receipt' },
];

const RIGHT_TABS: Array<{
  key: RootTab;
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
  activeIcon: keyof typeof Ionicons.glyphMap;
}> = [
  { key: 'loans', label: 'Préstamos', icon: 'people-outline', activeIcon: 'people' },
  { key: 'savings', label: 'Ahorro', icon: 'shield-outline', activeIcon: 'shield-checkmark' },
  { key: 'profile', label: 'Perfil', icon: 'person-outline', activeIcon: 'person' },
];

export const AppNavigator: React.FC = () => {
  const {
    profile,
    activeAccountId,
    signOutAccount,
    hydrated,
    storageError,
    clearStorageError,
  } = useQash();
  const { colors, isDark } = useAppTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const [activeTab, setActiveTab] = useState<RootTab>('dashboard');
  const [quickModalOpen, setQuickModalOpen] = useState(false);
  const [quickInitialType, setQuickInitialType] = useState<TransactionType>('gasto');
  // Fail-closed: desbloqueado ligado explícitamente al ID de la cuenta autenticada
  const [unlockedAccountId, setUnlockedAccountId] = useState<string | null>(null);
  const biometricPromptActiveRef = useRef(false);
  const isUnlockedForCurrent = Boolean(activeAccountId && unlockedAccountId === profile.id);

  useEffect(() => {
    setActiveTab('dashboard');
  }, [activeAccountId]);

  useEffect(() => {
    if (unlockedAccountId !== null && unlockedAccountId !== activeAccountId) {
      setUnlockedAccountId(null);
    }
  }, [activeAccountId, unlockedAccountId]);

  useEffect(() => {
    if (!profile.pin_habilitado) {
      setUnlockedAccountId(null);
    }
  }, [profile.pin_habilitado]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (nextState) => {
      if (
        (nextState === 'background' || nextState === 'inactive') &&
        profile.pin_habilitado &&
        !biometricPromptActiveRef.current
      ) {
        setUnlockedAccountId(null);
      }
    });
    return () => {
      subscription.remove();
    };
  }, [profile.pin_habilitado]);

  const openQuickAdd = (initialType: TransactionType) => {
    setQuickInitialType(initialType);
    setQuickModalOpen(true);
  };

  if (!hydrated) {
    return (
      <SafeAreaView style={styles.outerSafeArea}>
        <StatusBar style={isDark ? 'light' : 'dark'} />
        <View style={styles.gateLoadingBox} testID="app-loading-gate">
          <ActivityIndicator size="large" color={colors.primary} />
          <Text style={styles.gateLoadingText}>Cargando Qash de forma segura...</Text>
        </View>
      </SafeAreaView>
    );
  }

  if (!activeAccountId) {
    return (
      <SafeAreaView style={styles.outerSafeArea}>
        <StatusBar style={isDark ? 'light' : 'dark'} />
        <View style={styles.webShell}>
          <AccountSwitcherView />
        </View>
      </SafeAreaView>
    );
  }

  if (profile.pin_habilitado && !isUnlockedForCurrent) {
    return (
      <SafeAreaView style={styles.outerSafeArea}>
        <StatusBar style={isDark ? 'light' : 'dark'} />
        <PinLockOverlay
          key={profile.id}
          userId={profile.id}
          userName={profile.nombre}
          biometriaEnabled={profile.biometria_habilitada}
          onUnlock={() => setUnlockedAccountId(profile.id)}
          onSwitchAccount={() => {
            setUnlockedAccountId(null);
            void signOutAccount();
          }}
          onBiometricPromptStateChange={(active) => {
            biometricPromptActiveRef.current = active;
          }}
        />
      </SafeAreaView>
    );
  }

  const renderTabButton = (tab: (typeof LEFT_TABS)[number]) => {
    const isActive = activeTab === tab.key;
    return (
      <Pressable
        key={tab.key}
        onPress={() => setActiveTab(tab.key)}
        style={styles.tabItem}
        testID={`tab-${tab.key}`}
      >
        <Ionicons
          name={isActive ? tab.activeIcon : tab.icon}
          size={20}
          color={isActive ? colors.primary : colors.textMuted}
        />
        <Text style={[styles.tabLabel, isActive && styles.tabLabelActive]} numberOfLines={1}>
          {tab.label}
        </Text>
      </Pressable>
    );
  };

  return (
    <SafeAreaView style={styles.outerSafeArea}>
      <StatusBar style={isDark ? 'light' : 'dark'} />
      <View style={styles.webShell}>
        {storageError && (
          <View style={styles.storageAlertBanner}>
            <Text style={styles.storageAlertText}>{storageError}</Text>
            <Pressable onPress={clearStorageError}>
              <Ionicons name="close" size={16} color={colors.expense} />
            </Pressable>
          </View>
        )}

        <View style={styles.screenArea}>
          {activeTab === 'dashboard' && (
            <DashboardScreen
              onOpenQuickAdd={openQuickAdd}
              onNavigateTab={(tab) => setActiveTab(tab)}
            />
          )}
          {activeTab === 'history' && <HistoryScreen />}
          {activeTab === 'loans' && <LoansScreen />}
          {activeTab === 'savings' && <SavingsScreen />}
          {activeTab === 'profile' && (
            <ProfileScreen
              onLockNow={() => setUnlockedAccountId(null)}
              onPinConfigured={() => setUnlockedAccountId(profile.id)}
            />
          )}
        </View>

        <View style={styles.tabBar}>
          {LEFT_TABS.map(renderTabButton)}

          <View style={styles.fabSlot}>
            <Pressable
              onPress={() => openQuickAdd('gasto')}
              style={({ pressed }) => [styles.fabDocked, pressed && styles.fabPressed]}
              accessibilityLabel="Registro rápido"
              testID="global-fab-btn"
            >
              <Ionicons name="add" size={26} color={colors.textInverse} />
            </Pressable>
          </View>

          {RIGHT_TABS.map(renderTabButton)}
        </View>

        <QuickTransactionModal
          visible={quickModalOpen}
          initialType={quickInitialType}
          onClose={() => setQuickModalOpen(false)}
        />
      </View>
    </SafeAreaView>
  );
};

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    outerSafeArea: {
      flex: 1,
      backgroundColor: Platform.OS === 'web' ? colors.backgroundSubtle : colors.background,
    },
    gateLoadingBox: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      gap: spacing.md,
      backgroundColor: colors.background,
    },
    gateLoadingText: {
      ...typography.caption,
      color: colors.textSecondary,
    },
    webShell: {
      flex: 1,
      width: '100%',
      maxWidth: Platform.OS === 'web' ? 860 : undefined,
      alignSelf: 'center',
      backgroundColor: colors.background,
      borderLeftWidth: Platform.OS === 'web' ? 1 : 0,
      borderRightWidth: Platform.OS === 'web' ? 1 : 0,
      borderColor: colors.borderSoft,
    },
    storageAlertBanner: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      backgroundColor: colors.expenseSoft,
      borderBottomWidth: 1,
      borderBottomColor: colors.expense,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.xs,
    },
    storageAlertText: {
      ...typography.caption,
      color: colors.expense,
      flex: 1,
    },
    screenArea: {
      flex: 1,
    },
    tabBar: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: colors.surface,
      borderTopWidth: 1,
      borderTopColor: colors.borderSoft,
      paddingVertical: spacing.xs + 2,
      paddingHorizontal: spacing.xs,
    },
    tabItem: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      gap: 3,
      paddingVertical: 4,
    },
    fabSlot: {
      width: 58,
      alignItems: 'center',
      justifyContent: 'center',
    },
    fabDocked: {
      width: 46,
      height: 46,
      borderRadius: 23,
      backgroundColor: colors.primary,
      alignItems: 'center',
      justifyContent: 'center',
      elevation: 4,
      shadowColor: colors.shadowColor,
      shadowOpacity: 0.2,
      shadowRadius: 6,
      shadowOffset: { width: 0, height: 2 },
    },
    fabPressed: {
      transform: [{ scale: 0.95 }],
      opacity: 0.9,
    },
    tabLabel: {
      ...typography.micro,
      fontSize: 10,
      color: colors.textMuted,
    },
    tabLabelActive: {
      color: colors.primary,
    },
  });
