import { Ionicons } from '@expo/vector-icons';
import { StatusBar } from 'expo-status-bar';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Image, ActivityIndicator, AppState, Platform, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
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
import { radii, spacing, typography, type ThemeColors } from '../styles/theme';
import { useAppTheme } from '../styles/useAppTheme';
import type { LoanDirection, TransactionType } from '../types/models';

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
    sessionUnlockedAccountId,
    markSessionLocked,
    markSessionUnlocked,
    signOutAccount,
    hydrated,
    storageError,
    clearStorageError,
  } = useQash();
  const { colors, isDark } = useAppTheme();
  const { width } = useWindowDimensions();
  const isWideWeb = Platform.OS === 'web' && width >= 900;
  const styles = useMemo(() => createStyles(colors, isWideWeb), [colors, isWideWeb]);

  const [activeTab, setActiveTab] = useState<RootTab>('dashboard');
  const [loansDirection, setLoansDirection] = useState<'todos' | LoanDirection>('todos');
  const [authInitialMode, setAuthInitialMode] = useState<'login' | 'register' | 'recover'>('login');
  const [authRecoverEmail, setAuthRecoverEmail] = useState('');
  const [quickModalOpen, setQuickModalOpen] = useState(false);
  const [quickInitialType, setQuickInitialType] = useState<TransactionType>('gasto');
  // Fail-closed: desbloqueado ligado explícitamente al ID de la cuenta autenticada en contexto
  const biometricPromptActiveRef = useRef(false);
  const isUnlockedForCurrent = Boolean(activeAccountId && sessionUnlockedAccountId === profile.id);

  useEffect(() => {
    setActiveTab('dashboard');
    if (activeAccountId) {
      setAuthInitialMode('login');
      setAuthRecoverEmail('');
    }
  }, [activeAccountId]);

  useEffect(() => {
    if (sessionUnlockedAccountId !== null && sessionUnlockedAccountId !== activeAccountId) {
      markSessionLocked();
    }
  }, [activeAccountId, markSessionLocked, sessionUnlockedAccountId]);

  useEffect(() => {
    if (!profile.pin_habilitado && sessionUnlockedAccountId !== null) {
      markSessionLocked();
    }
  }, [markSessionLocked, profile.pin_habilitado, sessionUnlockedAccountId]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (nextState) => {
      if (
        (nextState === 'background' || nextState === 'inactive') &&
        profile.pin_habilitado &&
        !biometricPromptActiveRef.current
      ) {
        markSessionLocked();
      }
    });
    return () => {
      subscription.remove();
    };
  }, [markSessionLocked, profile.pin_habilitado]);

  const openQuickAdd = (initialType: TransactionType) => {
    setQuickInitialType(initialType);
    setQuickModalOpen(true);
  };

  const renderStorageBanner = () =>
    storageError ? (
      <View style={styles.storageAlertBanner} testID="storage-error-banner">
        <Text style={styles.storageAlertText}>{storageError}</Text>
        <Pressable onPress={clearStorageError}>
          <Ionicons name="close" size={16} color={colors.expense} />
        </Pressable>
      </View>
    ) : null;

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
        {renderStorageBanner()}
        <View style={styles.authShell}>
          <AccountSwitcherView
            initialMode={authInitialMode}
            initialRecoverEmail={authRecoverEmail}
          />
        </View>
      </SafeAreaView>
    );
  }

  if (profile.pin_habilitado && !isUnlockedForCurrent) {
    return (
      <SafeAreaView style={styles.outerSafeArea}>
        <StatusBar style={isDark ? 'light' : 'dark'} />
        {renderStorageBanner()}
        <PinLockOverlay
          key={profile.id}
          userId={profile.id}
          userName={profile.nombre}
          userEmail={profile.email}
          biometriaEnabled={profile.biometria_habilitada}
          onUnlock={() => markSessionUnlocked(profile.id)}
          onRecoverAccess={(email) => {
            setAuthRecoverEmail(email ?? '');
            setAuthInitialMode('recover');
            markSessionLocked();
            void signOutAccount();
          }}
          onSwitchAccount={() => {
            setAuthInitialMode('login');
            setAuthRecoverEmail('');
            markSessionLocked();
            void signOutAccount();
          }}
          onBiometricPromptStateChange={(active) => {
            biometricPromptActiveRef.current = active;
          }}
        />
      </SafeAreaView>
    );
  }

  const allTabs = [...LEFT_TABS, ...RIGHT_TABS];

  const renderTabButton = (tab: (typeof LEFT_TABS)[number]) => {
    const isActive = activeTab === tab.key;
    return (
      <Pressable
        key={tab.key}
        onPress={() => {
          if (tab.key === 'loans') setLoansDirection('todos');
          setActiveTab(tab.key);
        }}
        style={({ pressed }) => [styles.tabItem, pressed && { opacity: 0.75 }]}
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
        {renderStorageBanner()}

        <View style={isWideWeb ? styles.desktopBody : { flex: 1 }}>
          {isWideWeb && (
            <View style={styles.sidebarRail} testID="desktop-sidebar-nav">
              <View style={styles.sidebarBrand}>
                <Image
                  source={require('../assets/logos/qash-icon.png')}
                  style={styles.sidebarLogo}
                  resizeMode="contain"
                />
                <Text style={styles.sidebarBrandText}>Qash</Text>
              </View>

              <Pressable
                onPress={() => openQuickAdd('gasto')}
                style={({ pressed }) => [styles.sidebarAddBtn, pressed && styles.fabPressed]}
                testID="global-fab-btn"
              >
                <Ionicons name="add" size={18} color={colors.textInverse} />
                <Text style={styles.sidebarAddText}>Nuevo movimiento</Text>
              </Pressable>

              <View style={styles.sidebarNavList}>
                {allTabs.map((tab) => {
                  const isActive = activeTab === tab.key;
                  return (
                    <Pressable
                      key={tab.key}
                      onPress={() => {
                        if (tab.key === 'loans') setLoansDirection('todos');
                        setActiveTab(tab.key);
                      }}
                      style={({ pressed }) => [
                        styles.sidebarNavItem,
                        isActive && styles.sidebarNavItemActive,
                        pressed && { opacity: 0.8 },
                      ]}
                      testID={`tab-${tab.key}`}
                    >
                      <Ionicons
                        name={isActive ? tab.activeIcon : tab.icon}
                        size={19}
                        color={isActive ? colors.primary : colors.textSecondary}
                      />
                      <Text
                        style={[
                          styles.sidebarNavLabel,
                          isActive && styles.sidebarNavLabelActive,
                        ]}
                      >
                        {tab.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          )}

          <View style={styles.screenArea}>
            {activeTab === 'dashboard' && (
              <DashboardScreen
                onOpenQuickAdd={openQuickAdd}
                onNavigateTab={(tab) => {
                  if (tab === 'loans') setLoansDirection('todos');
                  setActiveTab(tab);
                }}
                onNavigateLoans={(dir) => {
                  setLoansDirection(dir);
                  setActiveTab('loans');
                }}
              />
            )}
            {activeTab === 'history' && <HistoryScreen />}
            {activeTab === 'loans' && <LoansScreen initialDirection={loansDirection} />}
            {activeTab === 'savings' && <SavingsScreen />}
            {activeTab === 'profile' && (
              <ProfileScreen
                onLockNow={() => markSessionLocked()}
                onPinConfigured={() => markSessionUnlocked(profile.id)}
                onBiometricPromptStateChange={(active) => {
                  biometricPromptActiveRef.current = active;
                }}
              />
            )}
          </View>
        </View>

        {!isWideWeb && (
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
        )}

        <QuickTransactionModal
          visible={quickModalOpen}
          initialType={quickInitialType}
          onClose={() => setQuickModalOpen(false)}
        />
      </View>
    </SafeAreaView>
  );
};

const createStyles = (colors: ThemeColors, isWideWeb: boolean) =>
  StyleSheet.create({
    outerSafeArea: {
      flex: 1,
      backgroundColor: Platform.OS === 'web' ? colors.backgroundSubtle : colors.background,
    },
    authShell: {
      flex: 1,
      width: '100%',
      backgroundColor: colors.background,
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
      maxWidth: Platform.OS === 'web' ? (isWideWeb ? 1020 : 860) : undefined,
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
    desktopBody: {
      flex: 1,
      flexDirection: 'row',
    },
    sidebarRail: {
      width: 224,
      backgroundColor: colors.surface,
      borderRightWidth: 1,
      borderRightColor: colors.borderSoft,
      padding: spacing.md,
      gap: spacing.md,
    },
    sidebarBrand: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      paddingVertical: spacing.xs,
    },
    sidebarLogo: {
      width: 30,
      height: 30,
      borderRadius: 8,
    },
    sidebarBrandText: {
      ...typography.h2,
      color: colors.textPrimary,
    },
    sidebarAddBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      backgroundColor: colors.primary,
      borderRadius: radii.md,
      paddingVertical: spacing.sm + 2,
      paddingHorizontal: spacing.md,
    },
    sidebarAddText: {
      ...typography.caption,
      color: colors.textInverse,
      fontWeight: '700',
    },
    sidebarNavList: {
      gap: 4,
    },
    sidebarNavItem: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm + 2,
      borderRadius: radii.md,
    },
    sidebarNavItemActive: {
      backgroundColor: colors.primarySoft,
    },
    sidebarNavLabel: {
      ...typography.body,
      color: colors.textSecondary,
      fontWeight: '600',
    },
    sidebarNavLabelActive: {
      color: colors.primary,
      fontWeight: '700',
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
