import { Ionicons } from '@expo/vector-icons';
import React, { useEffect, useMemo, useState } from 'react';
import {
  Image,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { PasswordStrengthMeter } from '../../components/PasswordStrengthMeter';
import { PrimaryButton } from '../../components/PrimaryButton';
import { QashCard } from '../../components/QashCard';
import { StatusBadge } from '../../components/StatusBadge';
import { useQash } from '../../context/QashProvider';
import { radii, spacing, typography, type ThemeColors } from '../../styles/theme';
import { useAppTheme } from '../../styles/useAppTheme';
import type { AccessMethod, CurrencyCode } from '../../types/models';
import { validateTrustedIdentityEmail } from '../../utils/formatters';
import { validateAccessSecret } from '../../utils/pinSecurity';

type AuthTabMode = 'login' | 'register' | 'recover';

interface AccountSwitcherViewProps {
  initialMode?: AuthTabMode;
  initialRecoverEmail?: string;
}

export const AccountSwitcherView: React.FC<AccountSwitcherViewProps> = ({
  initialMode = 'login',
  initialRecoverEmail = '',
}) => {
  const {
    loginWithCredentials,
    createAccount,
    completeOnboardingSession,
    enterDemoMode,
    recoverAccessWithEmail,
  } = useQash();
  const { colors, isDark, toggleTheme } = useAppTheme();
  const { width } = useWindowDimensions();
  const isWide = width >= 780;
  const styles = useMemo(() => createStyles(colors, isWide), [colors, isWide]);

  const [mode, setMode] = useState<AuthTabMode>(initialMode);
  const [busy, setBusy] = useState(false);

  // Estado Iniciar Sesión (aislado sin mostrar cuentas existentes)
  const [loginEmail, setLoginEmail] = useState('');
  const [loginSecret, setLoginSecret] = useState('');
  const [showLoginSecret, setShowLoginSecret] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [loginSuccess, setLoginSuccess] = useState<string | null>(null);
  const [rotatedRecoveryKey, setRotatedRecoveryKey] = useState<string | null>(null);
  const [copiedKeyNotice, setCopiedKeyNotice] = useState<string | null>(null);
  const [hideRecoveryValue, setHideRecoveryValue] = useState(false);

  // Estado Crear Cuenta (separado PIN vs Contraseña para no perder texto al cambiar método)
  const [nombre, setNombre] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [moneda, setMoneda] = useState<CurrencyCode>('COP');
  const [authMethod, setAuthMethod] = useState<AccessMethod>('password');
  const [regPinSecret, setRegPinSecret] = useState('');
  const [regPinConfirm, setRegPinConfirm] = useState('');
  const [regPassSecret, setRegPassSecret] = useState('');
  const [regPassConfirm, setRegPassConfirm] = useState('');
  const [showRegSecret, setShowRegSecret] = useState(false);
  const [showRegConfirm, setShowRegConfirm] = useState(false);
  const [regError, setRegError] = useState<string | null>(null);
  const [recoveryConfirmed, setRecoveryConfirmed] = useState(false);
  const [issuedRecovery, setIssuedRecovery] = useState<{
    accountId: string;
    email: string;
    recoveryKey: string;
    onboardingToken: string;
  } | null>(null);

  // Estado Recuperar acceso asociado al correo
  const [recEmail, setRecEmail] = useState(initialRecoverEmail);
  const [recKey, setRecKey] = useState('');
  const [recMethod, setRecMethod] = useState<AccessMethod>('password');
  const [recPinSecret, setRecPinSecret] = useState('');
  const [recPinConfirm, setRecPinConfirm] = useState('');
  const [recPassSecret, setRecPassSecret] = useState('');
  const [recPassConfirm, setRecPassConfirm] = useState('');
  const [showRecSecret, setShowRecSecret] = useState(false);
  const [showRecConfirm, setShowRecConfirm] = useState(false);
  const [recError, setRecError] = useState<string | null>(null);
  const [privacyPolicyOpen, setPrivacyPolicyOpen] = useState(false);

  const regSecret = authMethod === 'pin' ? regPinSecret : regPassSecret;
  const regConfirm = authMethod === 'pin' ? regPinConfirm : regPassConfirm;
  const recSecret = recMethod === 'pin' ? recPinSecret : recPassSecret;
  const recConfirm = recMethod === 'pin' ? recPinConfirm : recPassConfirm;

  useEffect(() => {
    if (initialMode) {
      setMode(initialMode);
    }
    if (initialRecoverEmail) {
      setRecEmail(initialRecoverEmail);
    }
  }, [initialMode, initialRecoverEmail]);

  const handleCopyRecoveryKey = async (keyToCopy: string) => {
    try {
      if (Platform.OS === 'web' && typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(keyToCopy);
        setCopiedKeyNotice('¡Llave copiada al portapapeles!');
      } else {
        await Share.share({
          message: `Llave personal de recuperación Qash: ${keyToCopy}`,
        });
        setCopiedKeyNotice('Usa el menú compartir para guardarla.');
      }
    } catch {
      setCopiedKeyNotice('Selecciona y copia el código manualmente.');
    }
  };

  const handleLogin = async () => {
    if (busy) return;
    setBusy(true);
    setLoginError(null);
    setLoginSuccess(null);
    try {
      const res = await loginWithCredentials(loginEmail, loginSecret);
      if (!res.ok) {
        setLoginError(res.error ?? 'No se pudo iniciar sesión.');
      } else {
        setLoginSecret('');
        setRotatedRecoveryKey(null);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleEnterDemo = async () => {
    if (busy) return;
    setBusy(true);
    setLoginError(null);
    try {
      await enterDemoMode();
    } finally {
      setBusy(false);
    }
  };

  const handleRegister = async () => {
    if (busy) return;
    setRegError(null);

    if (!nombre.trim()) {
      setRegError('Ingresa tu nombre completo.');
      return;
    }

    const emailCheck = validateTrustedIdentityEmail(regEmail);
    if (!emailCheck.valid || !emailCheck.normalized) {
      setRegError(emailCheck.error ?? 'Usa un correo electrónico válido (@gmail.com, etc.).');
      return;
    }

    const secretCheck = validateAccessSecret(regSecret, authMethod);
    if (!secretCheck.valid || !secretCheck.clean) {
      setRegError(secretCheck.error ?? 'Revisa tu clave de acceso.');
      return;
    }

    const confirmMatch =
      authMethod === 'pin'
        ? regConfirm.trim() === secretCheck.clean
        : regConfirm === secretCheck.clean;
    if (!confirmMatch) {
      setRegError(
        authMethod === 'pin'
          ? 'La confirmación del PIN no coincide.'
          : 'La confirmación de la contraseña no coincide.',
      );
      return;
    }

    setBusy(true);
    try {
      const created = await createAccount({
        nombre: nombre.trim(),
        email: emailCheck.normalized,
        moneda,
        tema: isDark ? 'oscuro' : 'claro',
        authMethod,
        secret: secretCheck.clean,
        seedDemo: false,
        deferSignIn: true,
      });

      setCopiedKeyNotice(null);
      setHideRecoveryValue(false);
      setRecoveryConfirmed(false);
      setIssuedRecovery({
        accountId: created.id,
        email: created.email,
        recoveryKey: created.recoveryKey ?? '',
        onboardingToken: created.onboardingToken ?? '',
      });
      setNombre('');
      setRegEmail('');
      setRegPinSecret('');
      setRegPinConfirm('');
      setRegPassSecret('');
      setRegPassConfirm('');
    } catch (error) {
      setRegError(error instanceof Error ? error.message : 'No se pudo crear la cuenta.');
    } finally {
      setBusy(false);
    }
  };

  const handleFinishRecoveryOnboarding = async () => {
    if (!issuedRecovery || busy) return;
    setBusy(true);
    try {
      const res = await completeOnboardingSession(
        issuedRecovery.accountId,
        issuedRecovery.onboardingToken,
      );
      const email = issuedRecovery.email;
      setIssuedRecovery(null);
      setCopiedKeyNotice(null);
      if (!res.ok) {
        setMode('login');
        setLoginEmail(email);
        setLoginError(res.error ?? 'Inicia sesión con tu nueva cuenta.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleRecover = async () => {
    if (busy) return;
    setRecError(null);

    const secretCheck = validateAccessSecret(recSecret, recMethod);
    if (!secretCheck.valid || !secretCheck.clean) {
      setRecError(secretCheck.error ?? 'La nueva clave no cumple con los requisitos.');
      return;
    }
    const confirmMatch =
      recMethod === 'pin'
        ? recConfirm.trim() === secretCheck.clean
        : recConfirm === secretCheck.clean;
    if (!confirmMatch) {
      setRecError(
        recMethod === 'pin'
          ? 'La confirmación del nuevo PIN no coincide.'
          : 'La confirmación de la nueva contraseña no coincide.',
      );
      return;
    }

    setBusy(true);
    try {
      const res = await recoverAccessWithEmail({
        email: recEmail,
        recoveryKey: recKey,
        newSecret: secretCheck.clean,
        authMethod: recMethod,
      });
      if (!res.ok) {
        setRecError(res.error ?? 'No se pudo restablecer el acceso.');
        return;
      }
      setLoginEmail(recEmail.trim().toLowerCase());
      setLoginSecret('');
      setRotatedRecoveryKey(res.recoveryKey ?? null);
      setCopiedKeyNotice(null);
      setHideRecoveryValue(false);
      setLoginSuccess('Clave restablecida de forma segura. Ya puedes iniciar sesión.');
      setRecKey('');
      setRecPinSecret('');
      setRecPinConfirm('');
      setRecPassSecret('');
      setRecPassConfirm('');
      setMode('login');
    } finally {
      setBusy(false);
    }
  };

  const renderMethodSelector = (
    activeMethod: AccessMethod,
    onSelect: (m: AccessMethod) => void,
    prefix: string,
  ) => (
    <View style={styles.segmentRow}>
      {([
        ['password', 'Contraseña segura', 'key-outline'],
        ['pin', 'PIN (4-6 dígitos)', 'keypad-outline'],
      ] as Array<[AccessMethod, string, keyof typeof Ionicons.glyphMap]>).map(([m, label, icon]) => {
        const active = activeMethod === m;
        return (
          <Pressable
            key={m}
            onPress={() => onSelect(m)}
            style={[styles.segmentBtn, active && styles.segmentBtnActive]}
            testID={`${prefix}-method-${m}`}
          >
            <Ionicons
              name={icon}
              size={16}
              color={active ? colors.primary : colors.textSecondary}
            />
            <Text style={[styles.segmentBtnText, active && styles.segmentBtnTextActive]}>
              {label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.scrollContent}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
      testID="account-switcher-view"
    >
      {/* Barra superior minimalista con cambio inmediato de tema */}
      <View style={styles.topUtilityBar}>
        <View style={styles.brandInline}>
          <Image
            source={require('../../assets/logos/qash-icon.png')}
            style={styles.miniLogo}
            resizeMode="contain"
          />
          <Text style={styles.brandWordmark}>Qash</Text>
        </View>

        <Pressable
          onPress={toggleTheme}
          style={styles.themeToggleBtn}
          accessibilityLabel="Cambiar entre tema claro y oscuro"
          testID="auth-theme-toggle-btn"
        >
          <Ionicons
            name={isDark ? 'sunny-outline' : 'moon-outline'}
            size={16}
            color={colors.primary}
          />
          <Text style={styles.themeToggleText}>{isDark ? 'Tema Claro' : 'Tema Oscuro'}</Text>
        </Pressable>
      </View>

      <View style={styles.layoutShell}>
        {/* Panel izquierdo estático: marca, frase bienvenida y seguridad local */}
        <View style={styles.heroColumn}>
          <View style={styles.heroLogoWrap}>
            <Image
              source={require('../../assets/logos/qash-icon.png')}
              style={styles.heroLogo}
              resizeMode="contain"
            />
          </View>

          <StatusBadge label="Privacidad 100% en tu equipo" tone="success" />
          <Text style={styles.heroHeadline}>Control fácil y real de tu dinero</Text>
          <Text style={styles.heroLead}>
            Tu dinero e historial viven solo en este dispositivo. Lleva ingresos, gastos, ahorros y
            préstamos sin cuentas compartidas ni conexiones externas.
          </Text>

          <View style={styles.featureList}>
            {[
              {
                icon: 'lock-closed-outline' as const,
                title: 'Cada persona en su espacio',
                desc: 'Tu correo y clave separan por completo tus finanzas de las de otros usuarios.',
              },
              {
                icon: 'shield-checkmark-outline' as const,
                title: 'Clave protegida en tu dispositivo',
                desc: 'Tu PIN o contraseña se guarda cifrada para que nadie más pueda abrir tu perfil.',
              },
              {
                icon: 'phone-portrait-outline' as const,
                title: 'Claro y rápido en móvil o web',
                desc: 'Registra gastos o abonos en segundos desde cualquier pantalla.',
              },
            ].map((item) => (
              <View key={item.title} style={styles.featureRow}>
                <View style={styles.featureIcon}>
                  <Ionicons name={item.icon} size={18} color={colors.primary} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.featureTitle}>{item.title}</Text>
                  <Text style={styles.featureDesc}>{item.desc}</Text>
                </View>
              </View>
            ))}
          </View>
        </View>

        {/* Panel derecho estático: Iniciar Sesión / Crear Cuenta / Recuperar */}
        <View style={styles.formColumn}>
          <QashCard style={styles.authCard}>
            {issuedRecovery ? (
              <View style={styles.formSection} testID="recovery-key-onboarding">
                <View style={styles.successHeader}>
                  <Ionicons name="shield-checkmark" size={24} color={colors.income} />
                  <Text style={styles.cardHeading}>¡Cuenta creada con éxito!</Text>
                </View>
                <Text style={styles.helperText}>
                  Guarda esta Llave de Recuperación en un lugar seguro. Como Qash no envía correos
                  ni usa nube, es el único modo de recuperar tu clave si la olvidas.
                </Text>

                <View style={styles.recoveryCodeBox}>
                  <Text style={styles.recoveryCodeLabel}>LLAVE DE RECUPERACIÓN (USO ÚNICO)</Text>
                  <Text style={styles.recoveryCodeValue} selectable testID="issued-recovery-key">
                    {hideRecoveryValue ? '••••-••••-••••-••••-••••' : issuedRecovery.recoveryKey}
                  </Text>
                  <View style={styles.recoveryMiniActions}>
                    <Pressable
                      onPress={() => {
                        void handleCopyRecoveryKey(issuedRecovery.recoveryKey);
                      }}
                      style={styles.copyMiniBtn}
                      testID="copy-recovery-key-btn"
                    >
                      <Ionicons name="copy-outline" size={14} color={colors.primary} />
                      <Text style={styles.copyMiniText}>Copiar llave</Text>
                    </Pressable>
                    <Pressable
                      onPress={() => setHideRecoveryValue((v) => !v)}
                      style={styles.copyMiniBtn}
                    >
                      <Ionicons
                        name={hideRecoveryValue ? 'eye-outline' : 'eye-off-outline'}
                        size={14}
                        color={colors.textSecondary}
                      />
                      <Text style={styles.copyMiniText}>
                        {hideRecoveryValue ? 'Mostrar' : 'Ocultar'}
                      </Text>
                    </Pressable>
                  </View>
                  {copiedKeyNotice && <Text style={styles.successText}>{copiedKeyNotice}</Text>}
                </View>

                <Pressable
                  onPress={() => setRecoveryConfirmed((v) => !v)}
                  style={styles.confirmCheckRow}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: recoveryConfirmed }}
                  testID="recovery-saved-checkbox"
                >
                  <Ionicons
                    name={recoveryConfirmed ? 'checkbox' : 'square-outline'}
                    size={20}
                    color={recoveryConfirmed ? colors.primary : colors.textSecondary}
                  />
                  <Text style={styles.confirmCheckText}>
                    Confirmo que copié o guardé mi Llave de Recuperación en un lugar seguro.
                  </Text>
                </Pressable>

                <PrimaryButton
                  label={busy ? 'Entrando...' : 'Ya la guardé · Entrar a Qash'}
                  onPress={() => {
                    void handleFinishRecoveryOnboarding();
                  }}
                  disabled={busy || !recoveryConfirmed}
                  testID="register-continue-btn"
                />
              </View>
            ) : (
              <>
                {mode !== 'recover' ? (
                  <View style={styles.topModeTabs}>
                    <Pressable
                      onPress={() => {
                        setMode('login');
                        setLoginError(null);
                      }}
                      style={[styles.modeTab, mode === 'login' && styles.modeTabActive]}
                      testID="auth-tab-login"
                    >
                      <Text
                        style={[styles.modeTabText, mode === 'login' && styles.modeTabTextActive]}
                      >
                        Iniciar Sesión
                      </Text>
                    </Pressable>
                    <Pressable
                      onPress={() => {
                        setMode('register');
                        setRegError(null);
                      }}
                      style={[styles.modeTab, mode === 'register' && styles.modeTabActive]}
                      testID="auth-tab-register"
                    >
                      <Text
                        style={[
                          styles.modeTabText,
                          mode === 'register' && styles.modeTabTextActive,
                        ]}
                      >
                        Registrarse
                      </Text>
                    </Pressable>
                  </View>
                ) : (
                  <View style={styles.recoverTopBar}>
                    <Pressable
                      onPress={() => {
                        setMode('login');
                        setRecError(null);
                      }}
                      style={styles.backLink}
                      testID="recover-back-btn"
                    >
                      <Ionicons name="arrow-back" size={16} color={colors.primary} />
                      <Text style={styles.backLinkText}>Volver a Iniciar Sesión</Text>
                    </Pressable>
                  </View>
                )}

                {mode === 'login' && (
                  <View style={styles.formSection} testID="auth-login-panel">
                    <Text style={styles.cardHeading}>Inicia sesión en tu cuenta</Text>
                    <Text style={styles.helperText}>
                      Ingresa tu correo y tu PIN o contraseña personal para abrir tus finanzas.
                    </Text>

                    {loginSuccess && <Text style={styles.successText}>{loginSuccess}</Text>}
                    {rotatedRecoveryKey && (
                      <View style={styles.recoveryCodeBox} testID="rotated-recovery-box">
                        <Text style={styles.recoveryCodeLabel}>
                          NUEVA LLAVE DE RECUPERACIÓN (LA ANTERIOR YA EXPIRÓ)
                        </Text>
                        <Text style={styles.recoveryCodeValue} selectable>
                          {hideRecoveryValue ? '••••-••••-••••-••••-••••' : rotatedRecoveryKey}
                        </Text>
                        <View style={styles.recoveryMiniActions}>
                          <Pressable
                            onPress={() => {
                              void handleCopyRecoveryKey(rotatedRecoveryKey);
                            }}
                            style={styles.copyMiniBtn}
                          >
                            <Ionicons name="copy-outline" size={14} color={colors.primary} />
                            <Text style={styles.copyMiniText}>Copiar nueva llave</Text>
                          </Pressable>
                          <Pressable
                            onPress={() => setHideRecoveryValue((v) => !v)}
                            style={styles.copyMiniBtn}
                          >
                            <Text style={styles.copyMiniText}>
                              {hideRecoveryValue ? 'Mostrar' : 'Ocultar'}
                            </Text>
                          </Pressable>
                        </View>
                        {copiedKeyNotice && <Text style={styles.successText}>{copiedKeyNotice}</Text>}
                      </View>
                    )}

                    <Text style={styles.label}>Correo electrónico</Text>
                    <TextInput
                      value={loginEmail}
                      onChangeText={(v) => {
                        setLoginEmail(v);
                        if (loginError) setLoginError(null);
                      }}
                      placeholder="tunombre@gmail.com"
                      placeholderTextColor={colors.textMuted}
                      keyboardType="email-address"
                      autoCapitalize="none"
                      autoCorrect={false}
                      maxLength={120}
                      style={styles.input}
                      testID="login-email-input"
                    />

                    <Text style={styles.label}>PIN o Contraseña</Text>
                    <View style={styles.passwordInputRow}>
                      <TextInput
                        value={loginSecret}
                        onChangeText={(v) => {
                          setLoginSecret(v);
                          if (loginError) setLoginError(null);
                        }}
                        placeholder="Ingresa tu PIN o contraseña"
                        placeholderTextColor={colors.textMuted}
                        autoCapitalize="none"
                        autoCorrect={false}
                        autoComplete="off"
                        spellCheck={false}
                        secureTextEntry={!showLoginSecret}
                        maxLength={64}
                        style={[styles.input, styles.passwordFlexInput]}
                        testID="login-secret-input"
                      />
                      <Pressable
                        onPress={() => setShowLoginSecret((s) => !s)}
                        style={styles.eyeBtn}
                        accessibilityLabel="Mostrar u ocultar clave"
                      >
                        <Ionicons
                          name={showLoginSecret ? 'eye-off-outline' : 'eye-outline'}
                          size={20}
                          color={colors.textSecondary}
                        />
                      </Pressable>
                    </View>

                    {loginError && <Text style={styles.errorText}>{loginError}</Text>}

                    <PrimaryButton
                      label={busy ? 'Verificando...' : 'Entrar a Qash'}
                      onPress={() => {
                        void handleLogin();
                      }}
                      disabled={busy}
                      testID="login-submit-btn"
                    />

                    <Pressable
                      onPress={() => {
                        setRecEmail(loginEmail.trim().toLowerCase());
                        setRecError(null);
                        setMode('recover');
                      }}
                      style={styles.recoverLinkBtn}
                      testID="auth-go-recover-btn"
                    >
                      <Text style={styles.recoverLinkText}>
                        ¿Olvidaste tu PIN o contraseña? Recupéralo aquí
                      </Text>
                    </Pressable>

                    <View style={styles.demoDivider}>
                      <Text style={styles.microHint}>
                        ¿Solo quieres conocer la app sin crear cuenta?
                      </Text>
                      <PrimaryButton
                        label="Probar modo demo (datos de ejemplo)"
                        variant="secondary"
                        onPress={() => {
                          void handleEnterDemo();
                        }}
                        disabled={busy}
                        testID="auth-enter-demo-btn"
                      />
                    </View>

                    {Platform.OS === 'web' && (
                      <Text style={styles.microHint}>
                        Nota en navegador: tus datos quedan en este navegador; usa clave fuerte y
                        cierra sesión en equipos compartidos.
                      </Text>
                    )}
                  </View>
                )}

                {mode === 'register' && (
                  <View style={styles.formSection} testID="auth-register-panel">
                    <Text style={styles.cardHeading}>Crea tu cuenta personal</Text>
                    <Text style={styles.helperText}>
                      Comienza con tu espacio propio en $0. Podrás alternar tema claro u oscuro en
                      cualquier momento.
                    </Text>

                    <Text style={styles.label}>Nombre completo</Text>
                    <TextInput
                      value={nombre}
                      onChangeText={(v) => {
                        setNombre(v);
                        if (regError) setRegError(null);
                      }}
                      placeholder="Ej. María López"
                      placeholderTextColor={colors.textMuted}
                      maxLength={80}
                      style={styles.input}
                      testID="new-account-name-input"
                    />

                    <Text style={styles.label}>Correo de identidad verificable</Text>
                    <TextInput
                      value={regEmail}
                      onChangeText={(v) => {
                        setRegEmail(v);
                        if (regError) setRegError(null);
                      }}
                      placeholder="tunombre@gmail.com"
                      placeholderTextColor={colors.textMuted}
                      keyboardType="email-address"
                      autoCapitalize="none"
                      autoCorrect={false}
                      maxLength={120}
                      style={styles.input}
                      testID="new-account-email-input"
                    />
                    <Text style={styles.microHint}>
                      Acepta dominios reales: @gmail.com, @outlook.com, @hotmail.com, @icloud.com,
                      @yahoo.com, @proton.me o correo institucional .edu (sin correos temporales).
                    </Text>

                    <Text style={styles.label}>Moneda principal</Text>
                    <View style={styles.chipsRow}>
                      {([
                        ['COP', 'COP ($)'],
                        ['USD', 'USD (US$)'],
                        ['EUR', 'EUR (€)'],
                      ] as Array<[CurrencyCode, string]>).map(([c, label]) => {
                        const active = moneda === c;
                        return (
                          <Pressable
                            key={c}
                            onPress={() => setMoneda(c)}
                            style={[styles.chip, active && styles.chipActive]}
                            testID={`register-currency-${c}`}
                          >
                            <Text style={[styles.chipText, active && styles.chipTextActive]}>
                              {label}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>

                    <Text style={styles.label}>Método de protección de acceso</Text>
                    {renderMethodSelector(
                      authMethod,
                      (nextMethod) => {
                        setAuthMethod(nextMethod);
                        setRegError(null);
                      },
                      'register',
                    )}

                    {authMethod === 'pin' ? (
                      <>
                        <Text style={styles.label}>PIN numérico (4 a 6 dígitos)</Text>
                        <View style={styles.passwordInputRow}>
                          <TextInput
                            value={regSecret}
                            onChangeText={(v) => {
                              setRegPinSecret(v.replace(/\D/g, '').slice(0, 6));
                              if (regError) setRegError(null);
                            }}
                            placeholder="Ej. 5839"
                            placeholderTextColor={colors.textMuted}
                            keyboardType="numeric"
                            autoCorrect={false}
                            autoComplete="off"
                            spellCheck={false}
                            secureTextEntry={!showRegSecret}
                            maxLength={6}
                            style={[styles.input, styles.passwordFlexInput]}
                            testID="new-account-pin-input"
                          />
                          <Pressable
                            onPress={() => setShowRegSecret((s) => !s)}
                            style={styles.eyeBtn}
                            accessibilityLabel="Mostrar u ocultar PIN"
                            testID="register-secret-eye-btn"
                          >
                            <Ionicons
                              name={showRegSecret ? 'eye-off-outline' : 'eye-outline'}
                              size={20}
                              color={colors.textSecondary}
                            />
                          </Pressable>
                        </View>

                        <Text style={styles.label}>Confirma tu PIN</Text>
                        <View style={styles.passwordInputRow}>
                          <TextInput
                            value={regConfirm}
                            onChangeText={(v) => {
                              setRegPinConfirm(v.replace(/\D/g, '').slice(0, 6));
                              if (regError) setRegError(null);
                            }}
                            placeholder="Vuelve a escribir tu PIN"
                            placeholderTextColor={colors.textMuted}
                            keyboardType="numeric"
                            autoCorrect={false}
                            autoComplete="off"
                            spellCheck={false}
                            secureTextEntry={!showRegConfirm}
                            maxLength={6}
                            style={[styles.input, styles.passwordFlexInput]}
                            testID="new-account-pin-confirm-input"
                          />
                          <Pressable
                            onPress={() => setShowRegConfirm((s) => !s)}
                            style={styles.eyeBtn}
                            accessibilityLabel="Mostrar u ocultar confirmación de PIN"
                            testID="register-confirm-eye-btn"
                          >
                            <Ionicons
                              name={showRegConfirm ? 'eye-off-outline' : 'eye-outline'}
                              size={20}
                              color={colors.textSecondary}
                            />
                          </Pressable>
                        </View>
                      </>
                    ) : (
                      <>
                        <Text style={styles.label}>Contraseña segura (letras, números y símbolo)</Text>
                        <View style={styles.passwordInputRow}>
                          <TextInput
                            value={regSecret}
                            onChangeText={(v) => {
                              setRegPassSecret(v);
                              if (regError) setRegError(null);
                            }}
                            placeholder="Ej. Nube#Verde94!"
                            placeholderTextColor={colors.textMuted}
                            autoCapitalize="none"
                            autoCorrect={false}
                            autoComplete="off"
                            spellCheck={false}
                            secureTextEntry={!showRegSecret}
                            maxLength={64}
                            style={[styles.input, styles.passwordFlexInput]}
                            testID="new-account-password-input"
                          />
                          <Pressable
                            onPress={() => setShowRegSecret((s) => !s)}
                            style={styles.eyeBtn}
                            accessibilityLabel="Mostrar u ocultar contraseña"
                            testID="register-secret-eye-btn"
                          >
                            <Ionicons
                              name={showRegSecret ? 'eye-off-outline' : 'eye-outline'}
                              size={20}
                              color={colors.textSecondary}
                            />
                          </Pressable>
                        </View>

                        <PasswordStrengthMeter password={regSecret} />

                        <Text style={styles.label}>Confirma tu contraseña</Text>
                        <View style={styles.passwordInputRow}>
                          <TextInput
                            value={regConfirm}
                            onChangeText={(v) => {
                              setRegPassConfirm(v);
                              if (regError) setRegError(null);
                            }}
                            placeholder="Vuelve a escribir tu contraseña"
                            placeholderTextColor={colors.textMuted}
                            autoCapitalize="none"
                            autoCorrect={false}
                            autoComplete="off"
                            spellCheck={false}
                            secureTextEntry={!showRegConfirm}
                            maxLength={64}
                            style={[styles.input, styles.passwordFlexInput]}
                            testID="new-account-password-confirm-input"
                          />
                          <Pressable
                            onPress={() => setShowRegConfirm((s) => !s)}
                            style={styles.eyeBtn}
                            accessibilityLabel="Mostrar u ocultar confirmación de contraseña"
                            testID="register-confirm-eye-btn"
                          >
                            <Ionicons
                              name={showRegConfirm ? 'eye-off-outline' : 'eye-outline'}
                              size={20}
                              color={colors.textSecondary}
                            />
                          </Pressable>
                        </View>
                      </>
                    )}

                    {regError && <Text style={styles.errorText}>{regError}</Text>}

                    <PrimaryButton
                      label={busy ? 'Creando cuenta...' : 'Crear mi cuenta Qash'}
                      onPress={() => {
                        void handleRegister();
                      }}
                      disabled={busy}
                      testID="new-account-submit-btn"
                    />
                  </View>
                )}

                {mode === 'recover' && (
                  <View style={styles.formSection} testID="auth-recover-panel">
                    <Text style={styles.cardHeading}>Recuperar o cambiar clave</Text>
                    <Text style={styles.helperText}>
                      Verifica tu correo registrado junto con tu Llave de Recuperación personal para
                      definir un nuevo PIN o contraseña segura.
                    </Text>

                    <Text style={styles.label}>Correo electrónico registrado</Text>
                    <TextInput
                      value={recEmail}
                      onChangeText={(v) => {
                        setRecEmail(v);
                        if (recError) setRecError(null);
                      }}
                      placeholder="tunombre@gmail.com"
                      placeholderTextColor={colors.textMuted}
                      keyboardType="email-address"
                      autoCapitalize="none"
                      maxLength={120}
                      style={styles.input}
                      testID="recover-email-input"
                    />

                    <Text style={styles.label}>Llave de Recuperación (QASH-XXXX-XXXX-XXXX-XXXX)</Text>
                    <TextInput
                      value={recKey}
                      onChangeText={(v) => {
                        setRecKey(v.toUpperCase());
                        if (recError) setRecError(null);
                      }}
                      placeholder="QASH-XXXX-XXXX-XXXX-XXXX"
                      placeholderTextColor={colors.textMuted}
                      autoCapitalize="characters"
                      autoCorrect={false}
                      autoComplete="off"
                      spellCheck={false}
                      maxLength={30}
                      style={styles.input}
                      testID="recover-key-input"
                    />

                    <Text style={styles.label}>Nuevo método de seguridad</Text>
                    {renderMethodSelector(
                      recMethod,
                      (nextMethod) => {
                        setRecMethod(nextMethod);
                        setRecError(null);
                      },
                      'recover',
                    )}

                    {recMethod === 'pin' ? (
                      <>
                        <Text style={styles.label}>Nuevo PIN (4 a 6 dígitos)</Text>
                        <View style={styles.passwordInputRow}>
                          <TextInput
                            value={recSecret}
                            onChangeText={(v) => setRecPinSecret(v.replace(/\D/g, '').slice(0, 6))}
                            placeholder="Ej. 4829"
                            placeholderTextColor={colors.textMuted}
                            keyboardType="numeric"
                            autoCorrect={false}
                            autoComplete="off"
                            spellCheck={false}
                            secureTextEntry={!showRecSecret}
                            maxLength={6}
                            style={[styles.input, styles.passwordFlexInput]}
                            testID="recover-pin-input"
                          />
                          <Pressable
                            onPress={() => setShowRecSecret((s) => !s)}
                            style={styles.eyeBtn}
                            accessibilityLabel="Mostrar u ocultar nuevo PIN"
                          >
                            <Ionicons
                              name={showRecSecret ? 'eye-off-outline' : 'eye-outline'}
                              size={20}
                              color={colors.textSecondary}
                            />
                          </Pressable>
                        </View>
                        <Text style={styles.label}>Confirmar nuevo PIN</Text>
                        <View style={styles.passwordInputRow}>
                          <TextInput
                            value={recConfirm}
                            onChangeText={(v) => setRecPinConfirm(v.replace(/\D/g, '').slice(0, 6))}
                            placeholder="Repite tu nuevo PIN"
                            placeholderTextColor={colors.textMuted}
                            keyboardType="numeric"
                            autoCorrect={false}
                            autoComplete="off"
                            spellCheck={false}
                            secureTextEntry={!showRecConfirm}
                            maxLength={6}
                            style={[styles.input, styles.passwordFlexInput]}
                            testID="recover-pin-confirm-input"
                          />
                          <Pressable
                            onPress={() => setShowRecConfirm((s) => !s)}
                            style={styles.eyeBtn}
                            accessibilityLabel="Mostrar u ocultar confirmación de PIN"
                          >
                            <Ionicons
                              name={showRecConfirm ? 'eye-off-outline' : 'eye-outline'}
                              size={20}
                              color={colors.textSecondary}
                            />
                          </Pressable>
                        </View>
                      </>
                    ) : (
                      <>
                        <Text style={styles.label}>Nueva contraseña segura</Text>
                        <View style={styles.passwordInputRow}>
                          <TextInput
                            value={recSecret}
                            onChangeText={(v) => setRecPassSecret(v)}
                            placeholder="Ej. Nube#Verde94!"
                            placeholderTextColor={colors.textMuted}
                            autoCapitalize="none"
                            autoCorrect={false}
                            autoComplete="off"
                            spellCheck={false}
                            secureTextEntry={!showRecSecret}
                            maxLength={64}
                            style={[styles.input, styles.passwordFlexInput]}
                            testID="recover-password-input"
                          />
                          <Pressable
                            onPress={() => setShowRecSecret((s) => !s)}
                            style={styles.eyeBtn}
                            accessibilityLabel="Mostrar u ocultar nueva contraseña"
                          >
                            <Ionicons
                              name={showRecSecret ? 'eye-off-outline' : 'eye-outline'}
                              size={20}
                              color={colors.textSecondary}
                            />
                          </Pressable>
                        </View>
                        <PasswordStrengthMeter password={recSecret} />
                        <Text style={styles.label}>Confirmar nueva contraseña</Text>
                        <View style={styles.passwordInputRow}>
                          <TextInput
                            value={recConfirm}
                            onChangeText={(v) => setRecPassConfirm(v)}
                            placeholder="Repite tu nueva contraseña"
                            placeholderTextColor={colors.textMuted}
                            autoCapitalize="none"
                            autoCorrect={false}
                            autoComplete="off"
                            spellCheck={false}
                            secureTextEntry={!showRecConfirm}
                            maxLength={64}
                            style={[styles.input, styles.passwordFlexInput]}
                            testID="recover-password-confirm-input"
                          />
                          <Pressable
                            onPress={() => setShowRecConfirm((s) => !s)}
                            style={styles.eyeBtn}
                            accessibilityLabel="Mostrar u ocultar confirmación de contraseña"
                          >
                            <Ionicons
                              name={showRecConfirm ? 'eye-off-outline' : 'eye-outline'}
                              size={20}
                              color={colors.textSecondary}
                            />
                          </Pressable>
                        </View>
                      </>
                    )}

                    {recError && <Text style={styles.errorText}>{recError}</Text>}

                    <PrimaryButton
                      label={busy ? 'Actualizando...' : 'Restablecer acceso'}
                      onPress={() => {
                        void handleRecover();
                      }}
                      disabled={busy}
                      testID="recover-submit-btn"
                    />
                  </View>
                )}
              </>
            )}
            <Pressable
              onPress={() => setPrivacyPolicyOpen(true)}
              style={styles.privacyLinkRow}
              accessibilityLabel="Ver política de privacidad local de Qash"
              testID="auth-privacy-policy-btn"
            >
              <Ionicons name="shield-checkmark-outline" size={14} color={colors.textSecondary} />
              <Text style={styles.privacyLinkText}>
                Política de Privacidad y Seguridad Local (privacy-policy)
              </Text>
            </Pressable>
          </QashCard>
        </View>
      </View>

      <Modal
        visible={privacyPolicyOpen}
        animationType="fade"
        transparent
        accessibilityViewIsModal
        onRequestClose={() => setPrivacyPolicyOpen(false)}
      >
        <View style={styles.privacyBackdrop}>
          <View style={styles.privacyDialog} accessibilityViewIsModal>
            <Text style={styles.cardHeading}>Política de Privacidad de Qash</Text>
            <ScrollView style={{ maxHeight: 340 }} contentContainerStyle={{ gap: 8 }}>
              <Text style={styles.helperText}>
                1. 100% Local-First: Tus ingresos, gastos, ahorros, préstamos y cuentas viven
                exclusivamente en este dispositivo, aislados por usuario. Qash no envía tus datos a
                servidores externos, analíticas ni anuncios.
              </Text>
              <Text style={styles.helperText}>
                2. Credenciales y Biometría: Tu PIN o contraseña segura y llave de recuperación se
                guardan únicamente con hash PBKDF2-HMAC-SHA256 + sal única en almacenamiento seguro
                del dispositivo, con bloqueo progresivo tras 5 intentos fallidos. La huella o rostro
                usa únicamente el sensor nativo del sistema operativo.
              </Text>
              <Text style={styles.helperText}>
                3. Alertas Bancarias (Opcional en Android): Si la activas, solo interpreta en el
                propio teléfono notificaciones de Nequi, Daviplata o Bancolombia, ignorando OTPs y
                mensajes ajenos.
              </Text>
              <Text style={styles.helperText}>
                4. Eliminación Total: Puedes exportar tu respaldo (PDF, JSON, CSV) o eliminar tu
                cuenta y sus registros en cualquier momento desde Perfil.
              </Text>
            </ScrollView>
            <PrimaryButton label="Entendido" onPress={() => setPrivacyPolicyOpen(false)} />
          </View>
        </View>
      </Modal>
    </ScrollView>
  );
};

const createStyles = (colors: ThemeColors, isWide: boolean) =>
  StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: colors.background,
    },
    scrollContent: {
      flexGrow: 1,
      paddingHorizontal: isWide ? spacing.xxl : spacing.lg,
      paddingVertical: isWide ? spacing.lg : spacing.lg,
      gap: isWide ? spacing.md : spacing.lg,
      justifyContent: isWide ? 'center' : 'flex-start',
    },
    topUtilityBar: {
      width: '100%',
      maxWidth: 960,
      alignSelf: 'center',
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    brandInline: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
    },
    miniLogo: {
      width: 28,
      height: 28,
      borderRadius: 8,
    },
    brandWordmark: {
      ...typography.h2,
      color: colors.textPrimary,
    },
    themeToggleBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.xs,
      borderRadius: radii.pill,
    },
    themeToggleText: {
      ...typography.caption,
      color: colors.textPrimary,
      fontWeight: '600',
    },
    layoutShell: {
      width: '100%',
      maxWidth: 960,
      alignSelf: 'center',
      flexDirection: isWide ? 'row' : 'column-reverse',
      alignItems: isWide ? 'flex-start' : 'stretch',
      gap: isWide ? spacing.xxxl : spacing.lg,
    },
    heroColumn: {
      flex: isWide ? 1 : undefined,
      gap: spacing.md,
      paddingTop: isWide ? spacing.md : 0,
      alignItems: isWide ? 'flex-start' : 'center',
    },
    heroLogoWrap: {
      width: 68,
      height: 68,
      borderRadius: radii.lg,
      backgroundColor: colors.primarySoft,
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: 1,
      borderColor: colors.borderSoft,
    },
    heroLogo: {
      width: 48,
      height: 48,
      borderRadius: 12,
    },
    heroHeadline: {
      fontSize: isWide ? 28 : 24,
      fontWeight: '800',
      letterSpacing: -0.4,
      color: colors.textPrimary,
      textAlign: isWide ? 'left' : 'center',
    },
    heroLead: {
      ...typography.body,
      color: colors.textSecondary,
      lineHeight: 20,
      textAlign: isWide ? 'left' : 'center',
    },
    featureList: {
      width: '100%',
      gap: spacing.sm,
      marginTop: spacing.sm,
    },
    featureRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: spacing.md,
      backgroundColor: colors.surface,
      borderRadius: radii.md,
      padding: spacing.md,
      borderWidth: 1,
      borderColor: colors.borderSoft,
    },
    featureIcon: {
      width: 34,
      height: 34,
      borderRadius: radii.sm,
      backgroundColor: colors.primarySoft,
      alignItems: 'center',
      justifyContent: 'center',
    },
    featureTitle: {
      ...typography.h3,
      fontSize: 13.5,
      color: colors.textPrimary,
    },
    featureDesc: {
      ...typography.caption,
      color: colors.textSecondary,
      marginTop: 2,
    },
    formColumn: {
      flex: isWide ? 1.05 : undefined,
      width: '100%',
    },
    authCard: {
      gap: spacing.md,
      padding: isWide ? spacing.lg : spacing.lg,
    },
    topModeTabs: {
      flexDirection: 'row',
      backgroundColor: colors.surfaceMuted,
      borderRadius: radii.md,
      padding: 4,
      gap: 4,
    },
    modeTab: {
      flex: 1,
      paddingVertical: spacing.sm,
      alignItems: 'center',
      borderRadius: radii.sm,
    },
    modeTabActive: {
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.borderSoft,
    },
    modeTabText: {
      ...typography.h3,
      fontSize: 14,
      color: colors.textSecondary,
    },
    modeTabTextActive: {
      color: colors.primary,
    },
    recoverTopBar: {
      flexDirection: 'row',
      alignItems: 'center',
    },
    backLink: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs,
    },
    backLinkText: {
      ...typography.caption,
      color: colors.primary,
      fontWeight: '600',
    },
    formSection: {
      gap: spacing.sm,
    },
    cardHeading: {
      ...typography.h2,
      color: colors.textPrimary,
    },
    helperText: {
      ...typography.caption,
      color: colors.textSecondary,
      lineHeight: 18,
      marginBottom: spacing.xs,
    },
    microHint: {
      ...typography.micro,
      color: colors.textMuted,
      marginTop: -2,
    },
    label: {
      ...typography.caption,
      color: colors.textSecondary,
      fontWeight: '600',
      marginTop: spacing.xs,
    },
    input: {
      backgroundColor: colors.surfaceMuted,
      color: colors.textPrimary,
      borderRadius: radii.md,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
      borderWidth: 1,
      borderColor: colors.border,
      ...typography.body,
    },
    passwordInputRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs,
    },
    passwordFlexInput: {
      flex: 1,
    },
    eyeBtn: {
      width: 42,
      height: 42,
      borderRadius: radii.md,
      backgroundColor: colors.surfaceMuted,
      borderWidth: 1,
      borderColor: colors.border,
      alignItems: 'center',
      justifyContent: 'center',
    },
    chipsRow: {
      flexDirection: 'row',
      gap: spacing.sm,
    },
    chip: {
      flex: 1,
      paddingVertical: spacing.sm,
      borderRadius: radii.md,
      borderWidth: 1,
      borderColor: colors.border,
      alignItems: 'center',
      backgroundColor: colors.surfaceMuted,
    },
    chipActive: {
      backgroundColor: colors.primarySoft,
      borderColor: colors.primary,
    },
    chipText: {
      ...typography.caption,
      color: colors.textSecondary,
      fontWeight: '600',
    },
    chipTextActive: {
      color: colors.primary,
    },
    segmentRow: {
      flexDirection: 'row',
      gap: spacing.sm,
    },
    segmentBtn: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: spacing.xs,
      paddingVertical: spacing.sm,
      paddingHorizontal: spacing.sm,
      borderRadius: radii.md,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surfaceMuted,
    },
    segmentBtnActive: {
      backgroundColor: colors.primarySoft,
      borderColor: colors.primary,
    },
    segmentBtnText: {
      ...typography.caption,
      color: colors.textSecondary,
      fontWeight: '600',
    },
    segmentBtnTextActive: {
      color: colors.primary,
    },
    recoverLinkBtn: {
      alignSelf: 'center',
      paddingVertical: spacing.xs,
    },
    recoverLinkText: {
      ...typography.caption,
      color: colors.accent,
      fontWeight: '600',
    },
    successHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
    },
    recoveryCodeBox: {
      backgroundColor: colors.surfaceMuted,
      borderWidth: 1,
      borderColor: colors.primary,
      borderRadius: radii.md,
      padding: spacing.md,
      alignItems: 'center',
      gap: 6,
      marginVertical: spacing.xs,
    },
    recoveryCodeLabel: {
      ...typography.micro,
      color: colors.textSecondary,
      textAlign: 'center',
    },
    recoveryCodeValue: {
      ...typography.h2,
      color: colors.primary,
      letterSpacing: 1,
      textAlign: 'center',
    },
    recoveryMiniActions: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      marginTop: 2,
    },
    copyMiniBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      paddingHorizontal: spacing.sm,
      paddingVertical: 5,
      borderRadius: radii.pill,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
    },
    copyMiniText: {
      ...typography.micro,
      color: colors.textPrimary,
      fontWeight: '600',
    },
    demoDivider: {
      marginTop: spacing.sm,
      paddingTop: spacing.sm,
      borderTopWidth: 1,
      borderTopColor: colors.borderSoft,
      gap: spacing.xs,
    },
    confirmCheckRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      paddingVertical: spacing.xs,
    },
    confirmCheckText: {
      ...typography.caption,
      color: colors.textPrimary,
      flex: 1,
    },
    errorText: {
      ...typography.caption,
      color: colors.expense,
      marginTop: 2,
    },
    successText: {
      ...typography.caption,
      color: colors.income,
      fontWeight: '600',
    },
    privacyLinkRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      paddingTop: spacing.xs,
    },
    privacyLinkText: {
      ...typography.micro,
      color: colors.textSecondary,
      textDecorationLine: 'underline',
    },
    privacyBackdrop: {
      flex: 1,
      backgroundColor: colors.backdrop,
      justifyContent: 'center',
      padding: spacing.xl,
    },
    privacyDialog: {
      backgroundColor: colors.surface,
      borderRadius: radii.xl,
      padding: spacing.xl,
      gap: spacing.md,
      borderWidth: 1,
      borderColor: colors.border,
      maxWidth: 460,
      width: '100%',
      alignSelf: 'center',
    },
  });
