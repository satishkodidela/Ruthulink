// RythuLink design system v3 — "warm harvest" consumer polish.
// Custom typography (Jakarta + Noto Telugu via AppText), SVG illustrations,
// animated tab bar / promo carousel / toast, gradient heroes, pastel tiles,
// spring press feedback, staggered entrances, morphing ADD steppers.
// Animation rules: transform/opacity only, springs, reduced-motion respected,
// no blur / no heavy images — 60fps on low-cost Android. Icons always paired
// with text labels; targets >=48dp; see docs/UX_FLOW.md.
import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import {
  KeyboardAvoidingView, Modal, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View,
  type StyleProp, type TextProps, type ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import Animated, {
  FadeIn, FadeInDown, FadeOut, LinearTransition, ZoomIn,
  useAnimatedStyle, useReducedMotion, useSharedValue,
  withRepeat, withSequence, withSpring, withTiming,
} from 'react-native-reanimated';
import { useLangStore, useT } from '@rythulink/i18n';
import { tokens, type AccentName, type Theme } from './tokens-only';
import { EmptyArt, FieldMotif, ProductArt, ProductBag, SuccessArt } from './illustrations';

export { BarChart, EmptyArt, FieldMotif, ProductArt, ProductBag, RouteArt, SuccessArt } from './illustrations';
export { useAppFonts } from './fonts';
export { PhotoFrame } from './photo';

export { tokens };
export type { AccentName, Theme };
export type IconName = keyof typeof MaterialCommunityIcons.glyphMap;

const ThemeCtx = createContext<Theme>(tokens.themes.farmer);
export const ThemeProvider = ({ accent, children }: { accent: AccentName; children: React.ReactNode }) => (
  <ThemeCtx.Provider value={tokens.themes[accent]}>{children}</ThemeCtx.Provider>
);
export const useTheme = () => useContext(ThemeCtx);
export const useAccent = () => useContext(ThemeCtx).accent;

/**
 * Language-aware text: Plus Jakarta Sans for Latin, Noto Sans Telugu for
 * Telugu, family chosen from the style's fontWeight. Use everywhere instead
 * of raw RN Text so both scripts render in the brand faces (no tofu).
 */
export function AppText({ style, ...props }: TextProps) {
  const lang = useLangStore((st) => st.lang);
  const flat = (StyleSheet.flatten(style) ?? {}) as { fontWeight?: string | number };
  const w = String(flat.fontWeight ?? '400');
  const weight = w === '800' || w === '900' ? 'extrabold'
    : w === '700' || w === 'bold' ? 'bold'
      : w === '600' || w === '500' ? 'semibold' : 'regular';
  const fontFamily = lang === 'te' ? tokens.fonts.telugu[weight] : tokens.fonts.latin[weight];
  return <Text {...props} style={[style, { fontFamily }]} />;
}
export const useFontFamily = (weight: 'regular' | 'semibold' | 'bold' | 'extrabold' = 'regular') => {
  const lang = useLangStore((st) => st.lang);
  return lang === 'te' ? tokens.fonts.telugu[weight] : tokens.fonts.latin[weight];
};

// Gradient fade height above Screen's bottom bar; scroll content reserves
// more than this below itself so the last item rests clear of the fade (#288).
const BOTTOM_FADE_HEIGHT = 28;

const SPRING = tokens.motion.spring;
const SPRING_SOFT = tokens.motion.springSoft;

const haptic = () => {
  try {
    const H = require('expo-haptics') as { impactAsync?: (s: unknown) => void; ImpactFeedbackStyle?: { Light: unknown } };
    H.impactAsync?.(H.ImpactFeedbackStyle?.Light);
  } catch { /* web / unavailable */ }
};

export function Icon({ name, size = 22, color = tokens.ink }: { name: IconName; size?: number; color?: string }) {
  return <MaterialCommunityIcons name={name} size={size} color={color} accessibilityElementsHidden importantForAccessibility="no" />;
}

/** Staggered fade/slide entrance. Delay capped so screenshots settle fast. */
export function FadeInView({ index = 0, children, style }: {
  index?: number; children: React.ReactNode; style?: StyleProp<ViewStyle>;
}) {
  const reduced = useReducedMotion();
  return (
    <Animated.View
      style={style}
      entering={reduced ? undefined : FadeInDown.delay(Math.min(index, 6) * 60).springify().damping(19).stiffness(190)}
    >
      {children}
    </Animated.View>
  );
}

/** Pressable with spring scale feedback + light haptic. */
export function AnimatedPressable({ children, onPress, disabled, style, accessibilityLabel, testID, scaleTo = 0.97, fill, selected, expanded }: {
  children: React.ReactNode; onPress?: () => void; disabled?: boolean;
  style?: StyleProp<ViewStyle>; accessibilityLabel?: string; testID?: string; scaleTo?: number;
  /** Stretch to the parent row height (paired buttons of equal height). */
  fill?: boolean;
  /** For toggle-like choices (e.g. language cards): exposed to screen readers. */
  selected?: boolean;
  /** For expand/collapse rows (e.g. shop Stock editors): exposed to screen readers. */
  expanded?: boolean;
}) {
  const reduced = useReducedMotion();
  const scale = useSharedValue(1);
  const anim = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));
  return (
    <Animated.View style={[anim, fill && { flex: 1 }, style]}>
      <Pressable style={fill ? { flex: 1 } : undefined}
        testID={testID} accessibilityRole="button" accessibilityLabel={accessibilityLabel}
        accessibilityState={{ disabled: !!disabled, selected, expanded }}
        aria-expanded={expanded} disabled={disabled}
        onPressIn={() => { if (!reduced) scale.value = withSpring(scaleTo, SPRING); }}
        onPressOut={() => { scale.value = withSpring(1, SPRING); }}
        onPress={() => { haptic(); onPress?.(); }}
      >
        {children}
      </Pressable>
    </Animated.View>
  );
}

export function Screen({ children, bottom, scroll = true, onRefresh, refreshing }: {
  children: React.ReactNode; bottom?: React.ReactNode; scroll?: boolean;
  onRefresh?: () => void; refreshing?: boolean;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const topInset = Math.max(insets.top, Platform.OS === 'ios' ? 47 : 24);
  const contentStyle = [s.scrollContent, { paddingTop: 14, paddingBottom: bottom ? BOTTOM_FADE_HEIGHT + 16 : 24 }];
  const body = scroll
    ? (
      <ScrollView
        contentContainerStyle={contentStyle} keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        refreshControl={onRefresh ? (
          <RefreshControl refreshing={!!refreshing} onRefresh={onRefresh}
            colors={[theme.accent]} tintColor={theme.accent} progressBackgroundColor={tokens.surface} />
        ) : undefined}
      >
        <View style={{ height: topInset }} />
        {children}
      </ScrollView>
    )
    : <View style={[contentStyle, { flex: 1 }]}>{children}</View>;
  return (
    <KeyboardAvoidingView style={s.screen} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      {body}
      {bottom ? (
        <View style={s.bottomWrap}>
          <LinearGradient colors={['rgba(255,251,243,0)', tokens.bg]} style={s.bottomFade} pointerEvents="none" />
          <View style={[s.bottomBar, { paddingBottom: Math.max(16, insets.bottom + 8) }]}>{bottom}</View>
        </View>
      ) : null}
    </KeyboardAvoidingView>
  );
}

/** Gradient hero header with soft decorative harvest circles. */
export function AppHeader({ title, subtitle, eyebrow, right, children, onEyebrowPress, eyebrowA11yLabel }: {
  title: string; subtitle?: string; eyebrow?: string;
  right?: React.ReactNode; children?: React.ReactNode;
  /** Makes the eyebrow chip a tappable control (e.g. change location), ≥48dp. */
  onEyebrowPress?: () => void; eyebrowA11yLabel?: string;
}) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const eyebrowChip = eyebrow ? (
    <View style={[
      { alignSelf: 'flex-start', maxWidth: '100%', backgroundColor: 'rgba(255,255,255,0.18)', borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6, marginBottom: 10 },
      onEyebrowPress ? { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 14 } : null,
    ]}>
      {onEyebrowPress ? <Icon name="map-marker" size={18} color="#C6F16D" /> : null}
      <AppText style={[s.eyebrow, { color: '#FFFFFF', marginBottom: 0 }, onEyebrowPress ? { flexShrink: 1 } : null]}
        numberOfLines={onEyebrowPress ? 1 : undefined}>{eyebrow}</AppText>
      {onEyebrowPress ? <Icon name="chevron-down" size={18} color="#FFFFFF" /> : null}
    </View>
  ) : null;
  return (
    <Animated.View entering={reduced ? undefined : FadeIn.duration(350)}>
      <LinearGradient
        colors={[...theme.gradient]} locations={[0, 0.58, 1]}
        start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }}
        style={[s.header, tokens.shadow]}
      >
        <View style={[s.heroCircle, s.heroCircleA]} />
        <View style={[s.heroCircle, s.heroCircleB]} />
        <View style={s.heroRow}>
          <View style={{ flex: 1 }}>
            {eyebrowChip && onEyebrowPress ? (
              <AnimatedPressable accessibilityLabel={eyebrowA11yLabel ?? eyebrow} scaleTo={0.97}
                onPress={onEyebrowPress} style={{ alignSelf: 'flex-start', maxWidth: '100%' }}>
                {eyebrowChip}
              </AnimatedPressable>
            ) : eyebrowChip}
            <AppText style={s.headerTitle} accessibilityRole="header">{title}</AppText>
            {subtitle ? <AppText style={[s.headerSub, { color: theme.onAccentMuted }]}>{subtitle}</AppText> : null}
          </View>
          {right}
        </View>
        {children}
        <View style={s.heroMotif} pointerEvents="none"><FieldMotif height={18} /></View>
      </LinearGradient>
    </Animated.View>
  );
}
export const HeroHeader = AppHeader;

export function PrimaryButton({ label, onPress, disabled, testID, icon, tone, fill, compact }: {
  label: string; onPress?: () => void; disabled?: boolean; testID?: string;
  icon?: IconName; tone?: 'accent' | 'amber'; fill?: boolean;
  /** Tighter side padding + one-line label for the BottomActionBar slot (#299). */
  compact?: boolean;
}) {
  const theme = useTheme();
  const inner = (
    <View style={[s.primaryInner, disabled && { opacity: 0.45 }]}>
      {icon ? <Icon name={icon} size={22} color={tone === 'amber' ? tokens.ink : '#fff'} /> : null}
      <AppText style={[s.primaryText, compact && { fontSize: 16.5 }, tone === 'amber' && { color: tokens.ink }]} numberOfLines={compact ? 1 : undefined} adjustsFontSizeToFit={compact} minimumFontScale={0.85}>{label}</AppText>
    </View>
  );
  return (
    <AnimatedPressable testID={testID} accessibilityLabel={label} disabled={disabled} onPress={onPress} fill={fill}>
      {tone === 'amber'
        ? <View style={[s.primary, fill && { flex: 1 }, compact && { paddingHorizontal: 12 }, { backgroundColor: tokens.amber }, tokens.shadow]}>{inner}</View>
        : (
          <LinearGradient colors={[...theme.button]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }}
            style={[s.primary, fill && { flex: 1 }, compact && { paddingHorizontal: 12 }, tokens.shadow, { shadowColor: theme.accent }]}>
            {inner}
          </LinearGradient>
        )}
    </AnimatedPressable>
  );
}

export function SecondaryButton({ label, onPress, danger, icon, disabled, fill }: {
  label: string; onPress?: () => void; danger?: boolean; icon?: IconName; disabled?: boolean;
  fill?: boolean;
}) {
  const theme = useTheme();
  const color = danger ? tokens.danger : theme.accent;
  return (
    <AnimatedPressable accessibilityLabel={label} disabled={disabled} onPress={onPress} fill={fill}>
      <View style={[s.secondary, fill && { flex: 1 }, disabled && { opacity: 0.45 }, { borderColor: danger ? '#F3C2BE' : tokens.borderStrong }, tokens.shadowSm]}>
        {icon ? <Icon name={icon} size={21} color={color} /> : null}
        <AppText style={[s.secondaryText, { color }]}>{label}</AppText>
      </View>
    </AnimatedPressable>
  );
}

export function Card({ children, onPress, style, index, accessibilityLabel, selected }: {
  children: React.ReactNode; onPress?: () => void; style?: StyleProp<ViewStyle>; index?: number;
  /** Composed label for pressable cards whose children carry the meaning
   *  (e.g. a shop row: name, place/distance, orderable status, #633). */
  accessibilityLabel?: string;
  /** Chosen-option cards (e.g. a product shop offer, #681): exposed to
   *  screen readers, not just drawn with a border/tint. */
  selected?: boolean;
}) {
  const inner = <View style={[s.card, tokens.shadowSm, style]}>{children}</View>;
  const wrapped = onPress
    ? (
      <AnimatedPressable onPress={onPress} scaleTo={0.985} accessibilityLabel={accessibilityLabel}
        selected={selected}>
        {inner}
      </AnimatedPressable>
    )
    : inner;
  return index === undefined ? wrapped : <FadeInView index={index}>{wrapped}</FadeInView>;
}

export const Display = ({ children }: { children: React.ReactNode }) => <AppText style={s.display}>{children}</AppText>;
export const Title = ({ children }: { children: React.ReactNode }) => <AppText style={s.title}>{children}</AppText>;
export const Body = ({ children, muted, bold }: { children: React.ReactNode; muted?: boolean; bold?: boolean }) => (
  <AppText style={[s.body, muted && { color: tokens.muted }, bold && { fontWeight: '700' }]}>{children}</AppText>
);
export const Caption = ({ children, numberOfLines }: { children: React.ReactNode; numberOfLines?: number }) => (
  <AppText style={s.caption} numberOfLines={numberOfLines}>{children}</AppText>
);
export const Eyebrow = ({ children }: { children: React.ReactNode }) => <AppText style={s.eyebrowInk}>{children}</AppText>;
export const SectionTitle = ({ children }: { children: React.ReactNode }) => <AppText style={s.section}>{children}</AppText>;

export function SectionHeader({ title, actionLabel, onAction }: {
  title: string; actionLabel?: string; onAction?: () => void;
}) {
  const theme = useTheme();
  return (
    <View style={s.sectionHeader}>
      <View style={{ width: 5, height: 26, borderRadius: 3, backgroundColor: tokens.amber }} />
      <AppText style={[s.section, { flex: 1 }]}>{title}</AppText>
      {actionLabel && onAction ? (
        <Pressable accessibilityRole="button" accessibilityLabel={actionLabel} onPress={onAction} style={s.sectionAction}>
          <AppText style={[s.sectionActionText, { color: theme.accent }]}>{actionLabel}</AppText>
          <Icon name="chevron-right" size={20} color={theme.accent} />
        </Pressable>
      ) : null}
    </View>
  );
}

export function PriceTag({ price, mrp, perLabel, large }: {
  price: string; mrp?: string; perLabel?: string; large?: boolean;
}) {
  return (
    <View style={s.priceRow}>
      <AppText style={large ? s.priceLarge : s.price}>{price}</AppText>
      {mrp ? <AppText style={s.mrpStrike}>{mrp}</AppText> : null}
      {perLabel ? <AppText style={s.caption}>{perLabel}</AppText> : null}
    </View>
  );
}

export function Chip({ label, selected, onPress, icon, disabled, accessibilityLabel }: {
  label: string; selected?: boolean; onPress?: () => void; icon?: IconName; disabled?: boolean;
  /** Distinct screen-reader label when the visible text alone is
   *  ambiguous (e.g. shop vs driver "3 ★" rating chips, #663). */
  accessibilityLabel?: string;
}) {
  const theme = useTheme();
  // A chip that does nothing (coming-soon district, current selection) must
  // not look or announce itself as a button: plain view, no shadow/press.
  if (!onPress || disabled) {
    return (
      <View
        accessibilityLabel={accessibilityLabel ?? label}
        accessibilityState={{ disabled: true, selected: !!selected }}
        style={[
          s.chip,
          selected
            ? { backgroundColor: theme.accent, borderColor: theme.accent }
            : { backgroundColor: 'transparent', borderColor: tokens.muted, borderStyle: 'dashed' },
        ]}
      >
        {icon ? <Icon name={icon} size={19} color={selected ? '#fff' : tokens.muted} /> : null}
        <AppText style={[s.chipText, selected ? { color: '#fff' } : { color: tokens.muted }]}>{label}</AppText>
      </View>
    );
  }
  return (
    <AnimatedPressable accessibilityLabel={accessibilityLabel ?? label} selected={selected} onPress={onPress} scaleTo={0.95}>
      <View style={[
        s.chip, tokens.shadowSm,
        selected
          ? { backgroundColor: theme.accent, borderColor: theme.accent }
          : { backgroundColor: tokens.surface, borderColor: tokens.border },
      ]}>
        {icon ? <Icon name={icon} size={19} color={selected ? '#fff' : theme.accent} /> : null}
        <AppText style={[s.chipText, selected && { color: '#fff' }]}>{label}</AppText>
      </View>
    </AnimatedPressable>
  );
}

/** Pastel category tile with icon well + label (consumer-app home pattern). */
export function CategoryTile({ label, icon, pastel = 0, selected, onPress }: {
  label: string; icon: IconName; pastel?: number; selected?: boolean; onPress?: () => void;
}) {
  const theme = useTheme();
  const p = tokens.pastels[pastel % tokens.pastels.length]!;
  return (
    <AnimatedPressable accessibilityLabel={label} selected={selected} onPress={onPress} scaleTo={0.93}>
      <View style={[s.catTile, tokens.shadowSm, selected && { borderColor: '#123524', backgroundColor: '#123524' }]}>
        <View style={[s.catWell, { backgroundColor: p.bg }]}>
          <Icon name={icon} size={28} color={p.ink} />
        </View>
        <View style={s.catLabelBox}>
          <AppText style={[s.catLabel, selected && { color: '#FFFFFF' }]} numberOfLines={2}>{label}</AppText>
        </View>
      </View>
    </AnimatedPressable>
  );
}

/** Pill search bar designed to overlap the hero (negative margin by parent). */
export function SearchBar({ value, onChangeText, placeholder, label }: {
  value: string; onChangeText: (v: string) => void; placeholder?: string; label: string;
}) {
  const { t } = useT();
  const theme = useTheme();
  const fontFamily = useFontFamily('semibold');
  const [focused, setFocused] = useState(false);
  return (
    <View style={[s.searchBar, tokens.shadow, focused && { borderColor: theme.accent }]}>
      <Icon name="magnify" size={24} color={theme.accent} />
      <TextInput
        accessibilityLabel={label} value={value} onChangeText={onChangeText}
        placeholder={placeholder} placeholderTextColor={tokens.muted}
        onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
        style={[s.searchInput, { fontFamily }]} returnKeyType="search"
      />
      {value ? (
        <Pressable accessibilityRole="button" accessibilityLabel={t('clearSearch')} onPress={() => onChangeText('')} style={s.searchClear}>
          <Icon name="close-circle" size={22} color={tokens.muted} />
        </Pressable>
      ) : null}
    </View>
  );
}

export function TextField(props: {
  label: string; value: string; onChangeText: (v: string) => void; placeholder?: string;
  keyboardType?: 'default' | 'phone-pad' | 'numeric' | 'email-address'; error?: string; testID?: string; maxLength?: number;
  secureTextEntry?: boolean; autoCapitalize?: 'none' | 'sentences' | 'words';
  icon?: IconName;
}) {
  const theme = useTheme();
  const { t } = useT();
  const fontFamily = useFontFamily('semibold');
  const [focused, setFocused] = useState(false);
  // Password fields get a show/hide eye (#355): a typo must be checkable
  // instead of delete-and-retype-blind. Starts hidden, value untouched.
  const [passwordVisible, setPasswordVisible] = useState(false);
  return (
    <View style={{ marginBottom: 4 }}>
      <AppText style={s.fieldLabel}>{props.label}</AppText>
      <View style={[
        s.inputWrap, tokens.shadowSm,
        focused && { borderColor: theme.accent },
        props.error ? { borderColor: tokens.danger } : null,
      ]}>
        {props.icon ? <Icon name={props.icon} size={21} color={theme.accent} /> : null}
        <TextInput
          testID={props.testID} accessibilityLabel={props.label} value={props.value}
          onChangeText={props.onChangeText} placeholder={props.placeholder}
          placeholderTextColor={tokens.muted}
          keyboardType={props.keyboardType ?? 'default'} maxLength={props.maxLength}
          secureTextEntry={!!props.secureTextEntry && !passwordVisible}
          autoCapitalize={props.autoCapitalize}
          onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
          style={[s.input, { fontFamily }]}
        />
        {props.secureTextEntry ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={passwordVisible ? t('hidePassword') : t('showPassword')}
            accessibilityState={{ selected: passwordVisible }}
            onPress={() => { haptic(); setPasswordVisible((v) => !v); }}
            style={s.passwordToggle}
          >
            <Icon name={passwordVisible ? 'eye-off-outline' : 'eye-outline'} size={24} color={theme.accent} />
          </Pressable>
        ) : null}
      </View>
      {props.error ? <AppText style={s.error}>{props.error}</AppText> : null}
    </View>
  );
}

/** Six-box OTP entry with a single underlying input. */
export function OtpInput({ value, onChangeText, label, error, testID, length = 6 }: {
  value: string; onChangeText: (v: string) => void; label: string; error?: string; testID?: string;
  /** Number of digit boxes (6 for sign-in OTPs, 4 for pickup codes). */
  length?: number;
}) {
  const theme = useTheme();
  const refs = useRef<Array<React.ElementRef<typeof TextInput> | null>>([]);
  const [focused, setFocused] = useState(-1);
  const setDigit = (i: number, raw: string) => {
    const digits = raw.replace(/[^0-9]/g, '');
    if (!digits) {
      onChangeText((value.slice(0, i) + value.slice(i + 1)).slice(0, length));
      return;
    }
    // Paste / autofill of the full code into any box fills all boxes.
    if (digits.length > 1) {
      onChangeText(digits.slice(0, length));
      refs.current[Math.min(digits.length, length - 1)]?.focus();
      return;
    }
    const next = (value.slice(0, i) + digits + value.slice(i + 1)).slice(0, length);
    onChangeText(next);
    if (i < length - 1) refs.current[i + 1]?.focus();
  };
  return (
    <View>
      <AppText style={s.fieldLabel}>{label}</AppText>
      <View style={s.otpRow}>
        {Array.from({ length }).map((_, i) => (
          <TextInput
            key={i}
            ref={(r) => { refs.current[i] = r; }}
            testID={i === 0 ? testID : undefined}
            accessibilityLabel={`${label} ${i + 1}`}
            value={value[i] ?? ''}
            onChangeText={(v) => setDigit(i, v)}
            onKeyPress={(e) => {
              if (e.nativeEvent.key === 'Backspace' && !value[i] && i > 0) refs.current[i - 1]?.focus();
            }}
            onFocus={() => setFocused(i)} onBlur={() => setFocused(-1)}
            keyboardType="number-pad" maxLength={length}
            autoComplete={i === 0 ? 'sms-otp' : 'off'} textContentType={i === 0 ? 'oneTimeCode' : 'none'}
            selectTextOnFocus
            style={[
              s.otpBox, s.otpDigit, tokens.shadowSm,
              i < value.length && { backgroundColor: theme.tint, borderColor: theme.accent },
              focused === i && { borderColor: theme.accent, borderWidth: 2.5 },
            ]}
          />
        ))}
      </View>
      {error ? <AppText style={s.error}>{error}</AppText> : null}
    </View>
  );
}

export function Badge({ label, tone = 'ok', icon, compact, singleLine }: {
  label: string; tone?: 'ok' | 'warn' | 'danger' | 'neutral' | 'amber'; icon?: IconName;
  /** Full-width strip variant (product card): one line, centred, auto-fit. */
  compact?: boolean;
  /** Keep the pill one line tall (product-card savings); long labels ellipsise. */
  singleLine?: boolean;
}) {
  const theme = useTheme();
  const map = {
    ok: [tokens.okBg, tokens.okInk], warn: [tokens.warnBg, tokens.warnInk],
    danger: [tokens.dangerBg, tokens.danger], neutral: [theme.tint, theme.tintInk],
    amber: ['#FFF0C9', tokens.amberInk],
  } as const;
  const [bg, fg] = map[tone];
  return (
    <View style={[s.badge, compact && s.badgeCompact, { backgroundColor: bg }]}>
      {icon ? <Icon name={icon} size={compact ? 14 : 15} color={fg} /> : null}
      <AppText
        style={[s.badgeText, compact && s.badgeTextCompact, { color: fg }]}
        numberOfLines={compact || singleLine ? 1 : undefined}
        adjustsFontSizeToFit={compact}
        minimumFontScale={0.85}
      >{label}</AppText>
    </View>
  );
}

export function Notice({ children, tone = 'warn', icon }: {
  children: React.ReactNode; tone?: 'warn' | 'ok' | 'info'; icon?: IconName;
}) {
  const theme = useTheme();
  const bg = tone === 'warn' ? tokens.warnBg : tone === 'ok' ? tokens.okBg : theme.tint;
  const fg = tone === 'warn' ? tokens.warnInk : tone === 'ok' ? tokens.okInk : theme.tintInk;
  const ic = icon ?? (tone === 'warn' ? 'alert-circle-outline' : tone === 'ok' ? 'check-circle-outline' : 'information-outline');
  const reduced = useReducedMotion();
  return (
    <Animated.View entering={reduced ? undefined : FadeInDown.springify().damping(20)} style={[s.notice, { backgroundColor: bg }]}>
      <View style={[s.noticeWell, { backgroundColor: 'rgba(255,255,255,0.65)' }]}>
        <Icon name={ic} size={21} color={fg} />
      </View>
      <AppText style={[s.noticeText, { color: fg }]}>{children}</AppText>
    </Animated.View>
  );
}

/** Gradient promo / reassurance banner with big visual. */
export function Banner({ title, subtitle, icon, emoji: _emoji, onPress, index }: {
  title: string; subtitle?: string; icon?: IconName; emoji?: string; // emoji kept for API compat, no longer rendered
  onPress?: () => void; index?: number;
}) {
  const theme = useTheme();
  const inner = (
    <LinearGradient colors={[...theme.gradient]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }}
      style={[s.banner, tokens.shadow]}>
      <View style={[s.heroCircle, s.bannerCircle]} />
      <View style={{ flex: 1 }}>
        <AppText style={s.bannerTitle}>{title}</AppText>
        {subtitle ? <AppText style={[s.bannerSub, { color: theme.onAccentMuted }]}>{subtitle}</AppText> : null}
      </View>
      <View style={s.bannerWell}>
        <Icon name={icon ?? 'sprout'} size={30} color="#fff" />
      </View>
    </LinearGradient>
  );
  const wrapped = onPress
    ? <AnimatedPressable accessibilityLabel={title} onPress={onPress} scaleTo={0.98}>{inner}</AnimatedPressable>
    : inner;
  return index === undefined ? wrapped : <FadeInView index={index}>{wrapped}</FadeInView>;
}

/** Number stepper with bounce on change. Buttons are 48dp circles.
 *  Defaults announce a quantity; pass decrease/increase/value labels when
 *  the number is something else (e.g. an opening hour, #601) or when
 *  several steppers share a screen (e.g. cart lines, #640) so screen
 *  readers hear what is actually being changed. */
export function Stepper({ value, onChange, min = 0, max = 999, compact,
  decreaseLabel, increaseLabel, valueLabel }: {
  value: number; onChange: (v: number) => void; min?: number; max?: number; compact?: boolean;
  decreaseLabel?: string; increaseLabel?: string; valueLabel?: string;
}) {
  const { t } = useT();
  const theme = useTheme();
  const reduced = useReducedMotion();
  const btn = (delta: number, icon: IconName, a11y: string) => {
    // At the bound the button must read as disabled (muted, no spring/haptic)
    // rather than looking enabled while the clamp silently does nothing.
    const atBound = delta < 0 ? value <= min : value >= max;
    return (
      <AnimatedPressable
        accessibilityLabel={a11y} scaleTo={0.88} disabled={atBound}
        onPress={() => onChange(Math.min(max, Math.max(min, value + delta)))}
      >
        <View style={[compact ? s.stepBtnSm : s.stepBtn, { backgroundColor: atBound ? tokens.border : theme.accent }]}>
          <Icon name={icon} size={compact ? 20 : 24} color={atBound ? tokens.muted : '#fff'} />
        </View>
      </AnimatedPressable>
    );
  };
  return (
    <View style={[s.stepper, { backgroundColor: theme.tint }]}>
      {btn(-1, 'minus', decreaseLabel ?? t('decreaseQty'))}
      <Animated.View key={value} entering={reduced ? undefined : ZoomIn.springify().damping(13).stiffness(320)}>
        <AppText style={[compact ? s.stepValueSm : s.stepValue, { color: theme.tintInk }]} accessibilityLabel={valueLabel ?? String(value)}>
          {value}
        </AppText>
      </Animated.View>
      {btn(1, 'plus', increaseLabel ?? t('increaseQty'))}
    </View>
  );
}

/** ADD button that morphs into a − qty + stepper (consumer-app pattern). */
export function AddButton({ qty, addLabel, onAdd, onChange, disabled }: {
  qty: number; addLabel: string; onAdd: () => void;
  onChange: (qty: number) => void; disabled?: boolean;
}) {
  const { t } = useT();
  const theme = useTheme();
  const reduced = useReducedMotion();
  // Morph spring when qty crosses zero after mount (ADD <-> stepper), so
  // the swap reads as the same control changing state. Mount/scroll in a
  // product grid never animates; reduced motion keeps the instant swap.
  const prevQty = useRef<number | null>(null);
  const crossedZero = prevQty.current !== null && (prevQty.current <= 0) !== (qty <= 0);
  const morph = useSharedValue(1);
  useEffect(() => {
    if (crossedZero && !reduced) {
      morph.value = 0.92;
      morph.value = withSpring(1, SPRING);
    }
    prevQty.current = qty;
  }, [qty, crossedZero, reduced, morph]);
  const morphStyle = useAnimatedStyle(() => ({ transform: [{ scale: morph.value }] }));
  return (
    <Animated.View style={[s.addWrap, morphStyle]}>
      {qty <= 0 ? (
        <AnimatedPressable accessibilityLabel={addLabel} disabled={disabled} onPress={onAdd} scaleTo={0.92}>
          <View style={[s.addBtn, tokens.shadowSm, disabled && { opacity: 0.45 }]}>
            <AppText
              style={addLabel.length > 12 ? s.addBtnTextLong : addLabel.length > 8 ? s.addBtnTextMedium : s.addBtnText}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.8}
            >{addLabel}</AppText>
            <Icon name="plus" size={19} color={tokens.ink} />
          </View>
        </AnimatedPressable>
      ) : (
        <View style={[s.addStepper, { backgroundColor: theme.accent }, tokens.shadowSm]}>
          <AnimatedPressable accessibilityLabel={t('decreaseQty')} disabled={disabled} scaleTo={0.85} onPress={() => onChange(qty - 1)}>
            <View style={s.addStepBtn}><Icon name="minus" size={21} color="#fff" /></View>
          </AnimatedPressable>
          <Animated.View key={qty} entering={reduced ? undefined : ZoomIn.springify().damping(13).stiffness(320)}>
            <AppText style={s.addQty}>{qty}</AppText>
          </Animated.View>
          <AnimatedPressable accessibilityLabel={t('increaseQty')} disabled={disabled} scaleTo={0.85} onPress={() => onChange(qty + 1)}>
            <View style={s.addStepBtn}><Icon name="plus" size={21} color="#fff" /></View>
          </AnimatedPressable>
        </View>
      )}
    </Animated.View>
  );
}

/** Grid product card: pastel visual, price emphasis, morphing ADD. */
export function ProductCard({ name, accessibilityLabel, emoji, category, seed, pastel = 0, brand, grade, weightKg, priceLabel, mrpLabel, perLabel, badge, savingsLabel, qty, addLabel, onAdd, onQtyChange, onPress, index, disabled }: {
  name: string; accessibilityLabel?: string; emoji?: string; category?: string; seed?: number; pastel?: number;
  brand?: string; grade?: string; weightKg?: number;
  priceLabel: string; mrpLabel?: string; perLabel?: string; badge?: React.ReactNode;
  savingsLabel?: string; qty: number; addLabel: string;
  onAdd: () => void; onQtyChange: (qty: number) => void; onPress?: () => void;
  index?: number; disabled?: boolean;
}) {
  const p = tokens.pastels[pastel % tokens.pastels.length]!;
  const { width: windowWidth } = useWindowDimensions();
  // At 360px a long catalogue name cannot fit two lines even at 14dp;
  // reserve a third line there instead of ellipsising the grade (#520).
  // The foot is marginTop:auto, so price/button stay aligned in the row.
  const titleLines = windowWidth < 380 && name.length > 28 ? 3 : 2;
  return (
      <View style={[s.productCard, tokens.shadowSm]}>
        <AnimatedPressable accessibilityLabel={accessibilityLabel ?? name} onPress={onPress} scaleTo={0.98}>
          <View style={[s.productVisual, badge ? s.productVisualBadged : null, { backgroundColor: p.bg }]}>
            {brand || grade
              ? <ProductBag brand={brand} grade={grade} weightKg={weightKg} size={badge ? 80 : 104} />
              : category
                ? <ProductArt category={category} seed={seed ?? pastel} size={badge ? 80 : 104} />
                : <AppText style={s.productEmoji}>{emoji}</AppText>}
            {badge ? <View style={s.productBadge}>{badge}</View> : null}
          </View>
          <AppText
            style={[
              name.length > 34 ? s.productNameLong : name.length > 28 ? s.productNameMedium : s.productName,
              titleLines === 3 ? s.productNameThreeLines : null,
            ]}
            numberOfLines={titleLines}
          >{name}</AppText>
          {savingsLabel ? <SavingsBadge label={savingsLabel} /> : null}
        </AnimatedPressable>
        <View style={s.productFoot}>
          <View style={{ flex: 1 }}>
            <PriceTag price={priceLabel} {...(mrpLabel ? { mrp: mrpLabel } : {})} />
            {perLabel ? <Caption numberOfLines={1}>{perLabel}</Caption> : null}
          </View>
          <AddButton qty={qty} addLabel={addLabel} onAdd={onAdd} onChange={onQtyChange} disabled={disabled} />
        </View>
      </View>
  );
}

/** Horizontal shop card for home rails / comparison lists. */
export function ShopCard({ name, meta, pills, priceLabel, onPress, index, width, accessibilityLabel }: {
  name: string; meta: string; pills?: React.ReactNode; priceLabel?: string;
  onPress?: () => void; index?: number; width?: number;
  /** Composed label (name, meta, status pills) for screen readers (#633);
   *  defaults to the shop name alone, as before. */
  accessibilityLabel?: string;
}) {
  const theme = useTheme();
  const inner = (
    <View style={[s.shopCard, tokens.shadowSm, width ? { width } : null]}>
      <View style={s.shopHead}>
        <View style={[s.shopWell, { backgroundColor: theme.tint }]}>
          <Icon name="storefront-outline" size={26} color={theme.tintInk} />
        </View>
        <View style={{ flex: 1 }}>
          <AppText style={s.shopName} numberOfLines={2}>{name}</AppText>
          <AppText style={[s.caption, s.shopMeta]} numberOfLines={2}>{meta}</AppText>
        </View>
        <Icon name="chevron-right" size={22} color={tokens.muted} />
      </View>
      {pills ? <View style={s.pillRow}>{pills}</View> : null}
      {priceLabel ? <AppText style={s.price}>{priceLabel}</AppText> : null}
    </View>
  );
  const wrapped = onPress
    ? (
      <AnimatedPressable accessibilityLabel={accessibilityLabel ?? name}
        onPress={onPress} scaleTo={0.98}>{inner}</AnimatedPressable>
    )
    : inner;
  return index === undefined ? wrapped : <FadeInView index={index}>{wrapped}</FadeInView>;
}

export function StatCard({ label, value, sub, icon, pastel = 0, index, onPress }: {
  label: string; value: string; sub?: string; icon: IconName; pastel?: number; index?: number;
  /** Optional: makes the card a button (e.g. jump to the matching list). */
  onPress?: () => void;
}) {
  const p = tokens.pastels[pastel % tokens.pastels.length]!;
  const inner = (
    <View style={[s.statCard, tokens.shadowSm, onPress ? { flex: undefined } : null]}>
      <View style={[s.statWell, { backgroundColor: p.bg }]}>
        <Icon name={icon} size={24} color={p.ink} />
      </View>
      <AppText style={[s.statValue, value.length > 5 && s.statValueLong]}>{value}</AppText>
      <AppText style={s.statLabel}>{label}</AppText>
      {sub ? <Caption>{sub}</Caption> : null}
    </View>
  );
  return (
    <FadeInView index={index ?? 0} style={{ flex: 1 }}>
      {onPress
        ? <AnimatedPressable onPress={onPress} accessibilityLabel={`${label}: ${value}`}>{inner}</AnimatedPressable>
        : inner}
    </FadeInView>
  );
}

/** Segmented control with spring sliding indicator (pickup / delivery). */
export function SegmentedControl({ options, value, onChange }: {
  options: { key: string; label: string; icon?: IconName }[];
  value: string; onChange: (key: string) => void;
}) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const [width, setWidth] = useState(0);
  const idx = Math.max(0, options.findIndex((o) => o.key === value));
  const segW = width > 0 ? (width - 8) / options.length : 0;
  const x = useSharedValue(0);
  const prevPlacement = useRef<{ idx: number; segW: number } | null>(null);
  useEffect(() => {
    if (segW <= 0) return;
    const target = idx * segW;
    const prev = prevPlacement.current;
    // Snap on first layout / same-selection width change / reduced motion;
    // spring only on a real selection switch (#313).
    if (!prev || prev.idx === idx || reduced) x.value = target;
    else x.value = withSpring(target, SPRING_SOFT);
    prevPlacement.current = { idx, segW };
  }, [idx, segW, reduced, x]);
  const indicator = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }] }));
  return (
    <View
      style={[s.segmented, { backgroundColor: tokens.bgWarm }]}
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
      accessibilityRole="tablist"
    >
      {segW > 0 ? (
        <Animated.View style={[s.segmentIndicator, { width: segW, backgroundColor: theme.accent }, tokens.shadowSm, indicator]} />
      ) : null}
      {options.map((o) => {
        const selected = o.key === value;
        return (
          <Pressable
            key={o.key} accessibilityRole="tab" accessibilityState={{ selected }}
            accessibilityLabel={o.label} onPress={() => { haptic(); onChange(o.key); }}
            style={s.segment}
          >
            {o.icon ? <Icon name={o.icon} size={20} color={selected ? '#fff' : theme.accent} /> : null}
            <AppText style={[s.segmentText, selected ? { color: '#fff' } : { color: tokens.ink }]} numberOfLines={2}>
              {o.label}
            </AppText>
          </Pressable>
        );
      })}
    </View>
  );
}

/** Spring toggle switch with label (shop open / driver online). */
export function ToggleRow({ label, value, onChange, sub, disabled }: {
  label: string; value: boolean; onChange: (v: boolean) => void; sub?: string;
  /** Busy switch (e.g. shop open/closed syncing, #689): inert + dimmed +
   *  announced disabled, never a tap that silently does nothing. */
  disabled?: boolean;
}) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  // One spring progress drives knob travel, track colour and icon crossfade
  // together; flipping colour/icon instantly left them ahead of the knob.
  const progress = useSharedValue(value ? 1 : 0);
  useEffect(() => {
    progress.value = reduced ? (value ? 1 : 0) : withSpring(value ? 1 : 0, SPRING);
  }, [value, reduced, progress]);
  const knob = useAnimatedStyle(() => ({ transform: [{ translateX: progress.value * 26 }] }));
  const trackOn = useAnimatedStyle(() => ({ opacity: progress.value }));
  const checkIcon = useAnimatedStyle(() => ({ opacity: progress.value }));
  const closeIcon = useAnimatedStyle(() => ({ opacity: 1 - progress.value }));
  return (
    <Pressable
      accessibilityRole="switch" accessibilityState={{ checked: value, disabled: !!disabled }}
      accessibilityLabel={label} disabled={disabled}
      onPress={() => { haptic(); onChange(!value); }}
      style={[s.toggleRow, disabled && { opacity: 0.45 }]}
    >
      <View style={{ flex: 1 }}>
        <AppText style={s.toggleLabel}>{label}</AppText>
        {sub ? <Caption>{sub}</Caption> : null}
      </View>
      <View style={[s.toggleTrack, { backgroundColor: '#D8CBB2' }]}>
        <Animated.View style={[s.toggleTrackOn, { backgroundColor: theme.accent }, trackOn]} />
        <Animated.View style={[s.toggleKnob, tokens.shadowSm, knob]}>
          <Animated.View style={[s.toggleIcon, closeIcon]}>
            <Icon name="close" size={16} color={tokens.muted} />
          </Animated.View>
          <Animated.View style={[s.toggleIcon, checkIcon]}>
            <Icon name="check" size={16} color={theme.accent} />
          </Animated.View>
        </Animated.View>
      </View>
    </Pressable>
  );
}

export function PulseDot({ color }: { color?: string }) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const scale = useSharedValue(1);
  const opacity = useSharedValue(0.55);
  useEffect(() => {
    if (reduced) return;
    scale.value = withRepeat(withSequence(withTiming(2.1, { duration: 900 }), withTiming(1, { duration: 0 })), -1);
    opacity.value = withRepeat(withSequence(withTiming(0, { duration: 900 }), withTiming(0.55, { duration: 0 })), -1);
  }, [reduced, scale, opacity]);
  const halo = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }], opacity: opacity.value }));
  const c = color ?? tokens.coral;
  return (
    <View style={s.pulseWrap}>
      <Animated.View style={[s.pulseHalo, { backgroundColor: c }, halo]} />
      <View style={[s.pulseCore, { backgroundColor: c, borderColor: theme.tint }]} />
    </View>
  );
}

/** Vertical order progress: fill line animates, current step pulses. */
export function ProgressStepper({ steps, current }: { steps: string[]; current: number }) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const [height, setHeight] = useState(0);
  const frac = steps.length > 1 ? Math.min(1, Math.max(0, current / (steps.length - 1))) : 1;
  const fill = useSharedValue(frac);
  const mounted = useRef(false);
  useEffect(() => {
    // Snap on first mount (real progress, no replay from zero); animate
    // only when progress actually changes. Transform only — never height.
    if (!mounted.current || reduced) {
      mounted.current = true;
      fill.value = frac;
      return;
    }
    fill.value = withTiming(frac, { duration: 700 });
  }, [frac, reduced, fill]);
  const fillStyle = useAnimatedStyle(() => ({
    transform: [{ scaleY: fill.value }],
    transformOrigin: 'top',
  }));
  const trackHeight = Math.max(0, height - 36);
  return (
    <View style={s.progressWrap} onLayout={(e) => setHeight(e.nativeEvent.layout.height)}>
      <View style={[s.progressTrack, { height: trackHeight }]} />
      <Animated.View style={[s.progressFill, { backgroundColor: theme.accent, height: trackHeight }, fillStyle]} />
      {steps.map((label, i) => {
        const done = i < current;
        const active = i === current;
        return (
          <FadeInView key={`${i}-${label}`} index={i}>
            <View style={s.progressRow}>
              <View style={[
                s.progressDot,
                done && { backgroundColor: theme.accent, borderColor: theme.accent },
                active && { backgroundColor: tokens.amber, borderColor: theme.accent },
              ]}>
                {done ? <Icon name="check" size={16} color="#fff" />
                  : active ? <PulseDot color={theme.accent} />
                    : <View style={s.progressTodo} />}
              </View>
              <AppText style={[
                s.progressLabel,
                active && { fontWeight: '800', color: tokens.ink },
                !done && !active && { color: tokens.muted },
              ]}>
                {label}
              </AppText>
            </View>
          </FadeInView>
        );
      })}
    </View>
  );
}

/** Big dashed pickup/delivery code ticket. */
export function TicketCard({ title, code, hint }: { title: string; code: string; hint?: string }) {
  const theme = useTheme();
  return (
    <View style={[s.ticket, { borderColor: theme.accent, backgroundColor: theme.tint }]}>
      <View style={[s.ticketNotch, s.ticketNotchL]} />
      <View style={[s.ticketNotch, s.ticketNotchR]} />
      <AppText style={[s.eyebrowInk, { color: theme.tintInk, textAlign: 'center' }]}>{title}</AppText>
      <AppText style={[s.ticketCode, { color: theme.tintInk }]} accessibilityLabel={code}>{code}</AppText>
      {hint ? <AppText style={[s.caption, { textAlign: 'center' }]}>{hint}</AppText> : null}
    </View>
  );
}

/** Floating bottom action bar: total on the left, main action on the right. */
export function BottomActionBar({ totalLabel, totalValue, actionLabel, onAction, disabled, icon }: {
  totalLabel?: string; totalValue?: string; actionLabel: string;
  onAction?: () => void; disabled?: boolean; icon?: IconName;
}) {
  return (
    <View style={[s.bottomAction, tokens.shadowLg]}>
      {totalValue ? (
        <View style={{ flex: 0.85 }}>
          {totalLabel ? <AppText style={s.bottomTotalLabel} numberOfLines={2}>{totalLabel}</AppText> : null}
          <AppText style={s.bottomTotal} numberOfLines={1}>{totalValue}</AppText>
        </View>
      ) : null}
      <View style={{ flex: totalValue ? 1.45 : 1 }}>
        <PrimaryButton compact label={actionLabel} onPress={onAction} disabled={disabled} {...(icon ? { icon } : {})} />
      </View>
    </View>
  );
}

/**
 * Layered harvest scene behind empty/error art: concentric rings, a sun dot
 * and field rows, so a waiting screen feels designed rather than blank.
 * Decoration only — hidden from accessibility, never intercepts touches.
 */
function StateScene({ tint, ring, children }: {
  tint: string; ring: string; children: React.ReactNode;
}) {
  return (
    <View style={[s.emptyWell, { backgroundColor: tint }]} pointerEvents="none"
      accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <View style={[s.emptyRing, s.emptyRingOuter, { borderColor: ring }]} />
      <View style={[s.emptyRing, s.emptyRingInner, { borderColor: ring }]} />
      <View style={s.emptySun} />
      {children}
      <View style={s.emptyField}>
        <FieldMotif color={ring} height={26} />
      </View>
    </View>
  );
}

export function EmptyState({ title, hint, emoji, kind = 'basket', actionLabel, onAction, actionIcon }: {
  title: string; hint?: string; emoji?: string; kind?: 'basket' | 'search' | 'truck';
  /** One clear next step, so an empty screen is never a dead end. */
  actionLabel?: string; onAction?: () => void; actionIcon?: IconName;
}) {
  const theme = useTheme();
  const artKind = emoji === '🔍' ? 'search' : emoji === '🛺' ? 'truck' : kind;
  const reduced = useReducedMotion();
  return (
    <View style={s.empty}>
      <Animated.View entering={reduced ? undefined : FadeInDown.springify().damping(20)} style={s.emptyInner}>
        <StateScene tint={theme.tint} ring={`${theme.accent}38`}>
          <EmptyArt kind={artKind} size={118} />
        </StateScene>
        <AppText style={s.emptyTitle} accessibilityRole="header">{title}</AppText>
        {hint ? <AppText style={s.emptyHint}>{hint}</AppText> : null}
      </Animated.View>
      {actionLabel && onAction ? (
        <View style={s.emptyAction}>
          <PrimaryButton label={actionLabel} onPress={onAction} {...(actionIcon ? { icon: actionIcon } : {})} />
        </View>
      ) : null}
    </View>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  const { t } = useT();
  const reduced = useReducedMotion();
  return (
    <View style={s.empty}>
      <Animated.View entering={reduced ? undefined : FadeInDown.springify().damping(20)} style={s.emptyInner}>
        <StateScene tint={tokens.dangerBg} ring={`${tokens.danger}30`}>
          <View style={s.errorBadge}>
            <Icon name="alert-circle-outline" size={42} color={tokens.danger} />
          </View>
        </StateScene>
        <AppText style={s.emptyTitle} accessibilityRole="header">{message}</AppText>
      </Animated.View>
      {onRetry ? (
        <View style={s.emptyAction}>
          <PrimaryButton label={t('retry')} icon="refresh" onPress={onRetry} />
        </View>
      ) : null}
    </View>
  );
}

/**
 * Shimmer sweep for skeletons: a soft light band travels across the card
 * (transform only). Reduced motion = completely static shapes.
 */
function SkeletonShell({ children, style }: { children: React.ReactNode; style?: ViewStyle }) {
  const reduced = useReducedMotion();
  const [width, setWidth] = useState(0);
  const progress = useSharedValue(0);
  useEffect(() => {
    if (reduced) return;
    progress.value = withRepeat(withTiming(1, { duration: 1400 }), -1, false);
  }, [reduced, progress]);
  const band = useAnimatedStyle(() => ({
    transform: [{ translateX: -width * 0.55 + progress.value * width * 1.65 }],
  }));
  return (
    <View style={[s.skelShell, style]} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      {children}
      {!reduced && width > 0 ? (
        <Animated.View pointerEvents="none" style={[s.skelBand, { width: width * 0.55 }, band]}>
          <LinearGradient
            colors={['rgba(255,255,255,0)', 'rgba(255,255,255,0.55)', 'rgba(255,255,255,0)']}
            start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={{ flex: 1 }}
          />
        </Animated.View>
      ) : null}
    </View>
  );
}

export function SkeletonCard() {
  const { t } = useT();
  return (
    <View style={[s.card, tokens.shadowSm]} accessibilityLabel={t('loading')}>
      <SkeletonShell>
        <View style={s.skelRow}>
          <View style={s.skelAvatar} />
          <View style={{ flex: 1, gap: 9 }}>
            <View style={[s.skelLine, { width: '62%', height: 20, marginBottom: 0 }]} />
            <View style={[s.skelLine, { width: '42%', marginBottom: 0 }]} />
          </View>
        </View>
        <View style={[s.skelLine, { width: '88%', marginTop: 14 }]} />
        <View style={[s.skelLine, s.skelPill]} />
      </SkeletonShell>
    </View>
  );
}

/** Big selectable language cards (first screen + settings). */
export function LanguagePicker() {
  const { t } = useT();
  const theme = useTheme();
  const lang = useLangStore((s) => s.lang);
  const setLang = useLangStore((s) => s.setLang);
  const reduced = useReducedMotion();
  const card = (key: 'en' | 'te', big: string, label: string) => {
    const selected = lang === key;
    return (
      <View style={{ flex: 1 }}>
        <AnimatedPressable accessibilityLabel={label} selected={selected} onPress={() => setLang(key)} scaleTo={0.96}>
          <View style={[
            s.langCard, tokens.shadowSm,
            selected
              ? { backgroundColor: theme.tint, borderColor: theme.accent }
              : { backgroundColor: tokens.surface, borderColor: tokens.border },
          ]}>
            <AppText style={[s.langBig, selected && { color: theme.accent }]}>{big}</AppText>
            <AppText style={s.caption}>{label}</AppText>
            {selected ? (
              <Animated.View
                entering={reduced ? undefined : ZoomIn.springify().damping(13).stiffness(320)}
                style={[s.langCheck, { backgroundColor: theme.accent }]}
                pointerEvents="none"
              >
                <Icon name="check" size={15} color="#fff" />
              </Animated.View>
            ) : null}
          </View>
        </AnimatedPressable>
      </View>
    );
  };
  return (
    <View>
      <SectionTitle>{t('chooseLanguage')}</SectionTitle>
      <View style={s.row}>
        {card('en', 'English', t('english'))}
        {card('te', 'తెలుగు', t('telugu'))}
      </View>
    </View>
  );
}

export function OfflineBanner({ offline }: { offline?: boolean }) {
  const { t } = useT();
  const reduced = useReducedMotion();
  if (!offline) return null;
  return (
    <Animated.View entering={reduced ? undefined : FadeInDown.springify().damping(20)} style={s.offline}>
      <Icon name="wifi-off" size={19} color={tokens.warnInk} />
      <AppText style={s.offlineText}>{t('offlineBanner')}</AppText>
    </Animated.View>
  );
}

export const Row = ({ children }: { children: React.ReactNode }) => <View style={s.row}>{children}</View>;
export const Spacer = ({ h = 12 }: { h?: number }) => <View style={{ height: h }} />;

/** "Save ₹30" pill — consumer-app savings cue, AA amber ink, always one line. */
export function SavingsBadge({ label }: { label: string }) {
  return <Badge label={label} tone="amber" icon="tag-outline" singleLine />;
}

/** Stock-level bar; turns amber/red as stock runs low. Transform-only:
 *  full-width fill scaled from the left. Snaps to the real level on mount
 *  (virtualised list rows remount on scroll — no refill replay) and under
 *  reduced motion; springs only when qty actually changes. qty 0 reads
 *  truly empty; small positive qty keeps a visible minimum. */
export function StockBar({ qty, max = 50, label }: { qty: number; max?: number; label: string }) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const pct = Math.min(1, Math.max(0, qty / Math.max(1, max)));
  const target = qty > 0 ? Math.max(0.03, pct) : 0;
  const scale = useSharedValue(target);
  const prevPct = useRef(target);
  useEffect(() => {
    if (prevPct.current === target) return;
    prevPct.current = target;
    scale.value = reduced ? target : withSpring(target, SPRING_SOFT);
  }, [target, reduced, scale]);
  const fill = useAnimatedStyle(() => ({
    transform: [{ scaleX: scale.value }],
    transformOrigin: 'left',
  }));
  const color = qty <= 0 ? tokens.danger : qty <= 5 ? tokens.coral : qty <= 12 ? '#D98E00' : theme.accent;
  return (
    <View accessibilityLabel={`${label}: ${qty}`} style={{ gap: 5 }}>
      <View style={s.stockTrack}>
        <Animated.View style={[s.stockFill, { backgroundColor: color }, fill]} />
      </View>
    </View>
  );
}

export interface TabItem { key: string; label: string; icon: IconName; badge?: number }

/** Animated bottom tab bar: sliding active pill, labels always visible,
 *  cart badge bounces when its count changes. Sits below screen bottom
 *  actions in the layout so flow CTAs never fight it. */
export function TabBar({ tabs, active, onPress }: {
  tabs: TabItem[]; active: string; onPress: (key: string) => void;
}) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const [width, setWidth] = useState(0);
  const idx = Math.max(0, tabs.findIndex((t) => t.key === active));
  const tabW = width > 0 ? (width - 16) / tabs.length : 0;
  const x = useSharedValue(0);
  // #292: snap on first layout (deep-link/restore to a non-first tab must
  // not slide the pill in from tab 0) and on width-only changes; spring
  // only when the user actually switches tabs.
  const placed = useRef<{ idx: number; tabW: number } | null>(null);
  useEffect(() => {
    if (tabW <= 0) return;
    const prev = placed.current;
    const target = idx * tabW;
    if (!prev || prev.idx === idx || reduced) x.value = target;
    else x.value = withSpring(target, SPRING_SOFT);
    placed.current = { idx, tabW };
  }, [idx, tabW, reduced, x]);
  const pill = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }] }));
  return (
    <View style={s.tabBarWrap}>
      <View
        style={[s.tabBar, tokens.shadowLg]}
        onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
        accessibilityRole="tablist"
      >
        {tabW > 0 ? (
          <Animated.View style={[s.tabPill, { width: tabW, backgroundColor: '#C6F16D' }, pill]} />
        ) : null}
        {tabs.map((tab) => {
          const selected = tab.key === active;
          return (
            <Pressable
              key={tab.key} accessibilityRole="tab" accessibilityState={{ selected }}
              accessibilityLabel={tab.badge ? `${tab.label}, ${tab.badge}` : tab.label}
              onPress={() => { haptic(); onPress(tab.key); }} style={s.tabItem}
            >
              <View>
                <Icon name={tab.icon} size={25} color={selected ? '#123524' : '#DFF5E3'} />
                {tab.badge ? (
                  <Animated.View
                    key={tab.badge}
                    entering={reduced ? undefined : ZoomIn.springify().damping(11).stiffness(340)}
                    style={[s.tabBadge, { backgroundColor: tokens.coral }]}
                  >
                    <AppText style={s.tabBadgeText}>{tab.badge > 99 ? '99+' : tab.badge}</AppText>
                  </Animated.View>
                ) : null}
              </View>
              <AppText
                style={[s.tabLabel, selected && { color: '#123524', fontWeight: '800' }]}
                numberOfLines={1}
              >
                {tab.label}
              </AppText>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

export interface PromoSlide { title: string; subtitle?: string; icon: IconName }

/** Page dot in a fixed 22dp slot: the pill scales on X (transform only,
 *  #309) so neighbouring dots never shift as the page changes. */
function CarouselDot({ active, accent }: { active: boolean; accent: string }) {
  const reduced = useReducedMotion();
  const scale = useSharedValue(active ? 1 : 0.36);
  useEffect(() => {
    scale.value = withTiming(active ? 1 : 0.36, { duration: reduced ? 0 : 220 });
  }, [active, reduced, scale]);
  const pill = useAnimatedStyle(() => ({ transform: [{ scaleX: scale.value }] }));
  return (
    <View style={s.carouselDotSlot}>
      <Animated.View
        style={[s.carouselDot, pill, { backgroundColor: active ? accent : tokens.borderStrong }]}
      />
    </View>
  );
}

/** Swipeable promo carousel with animated dots; auto-advances unless the
 *  user prefers reduced motion or has interacted recently. */
export function PromoCarousel({ slides, index }: { slides: PromoSlide[]; index?: number }) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const [width, setWidth] = useState(0);
  const [page, setPage] = useState(0);
  const pausedUntil = React.useRef(0);
  const scrollRef = React.useRef<{ scrollTo: (opts: { x: number; animated?: boolean }) => void } | null>(null);
  useEffect(() => {
    if (reduced || slides.length < 2 || width === 0) return undefined;
    const id = setInterval(() => {
      if (Date.now() < pausedUntil.current) return;
      setPage((prev) => {
        const next = (prev + 1) % slides.length;
        scrollRef.current?.scrollTo({ x: next * width, animated: true });
        return next;
      });
    }, 4500);
    return () => clearInterval(id);
  }, [reduced, slides.length, width]);
  const body = (
    <View onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      <ScrollView
        ref={scrollRef as never} horizontal pagingEnabled showsHorizontalScrollIndicator={false}
        onScrollBeginDrag={() => { pausedUntil.current = Date.now() + 12000; }}
        onMomentumScrollEnd={(e) => {
          if (width > 0) setPage(Math.round(e.nativeEvent.contentOffset.x / width));
        }}
      >
        {slides.map((slide) => (
          <View key={slide.title} style={{ width: width || undefined, paddingRight: 2 }}>
            <LinearGradient
              colors={[...theme.gradient]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }}
              style={[s.banner, tokens.shadow]}
            >
              <View style={[s.heroCircle, s.bannerCircle]} />
              <View style={{ flex: 1 }}>
                <AppText style={s.bannerTitle}>{slide.title}</AppText>
                {slide.subtitle ? (
                  <AppText style={[s.bannerSub, { color: theme.onAccentMuted }]}>{slide.subtitle}</AppText>
                ) : null}
              </View>
              <View style={s.bannerWell}><Icon name={slide.icon} size={30} color="#fff" /></View>
            </LinearGradient>
          </View>
        ))}
      </ScrollView>
      <View style={s.carouselDots} accessibilityElementsHidden>
        {slides.map((slide, i) => (
          <CarouselDot key={slide.title} active={i === page} accent={theme.accent} />
        ))}
      </View>
    </View>
  );
  return index === undefined ? body : <FadeInView index={index}>{body}</FadeInView>;
}

// --- Toast (add-to-cart etc.) -------------------------------------------------
type ToastState = { id: number; message: string; icon: IconName } | null;
let toastListeners: ((t: ToastState) => void)[] = [];
let toastSeq = 0;
export function showToast(message: string, icon: IconName = 'check-circle-outline') {
  toastSeq += 1;
  const toast = { id: toastSeq, message, icon };
  toastListeners.forEach((fn) => fn(toast));
}

/** Mount once per app layout; renders the latest toast above the tab bar. */
export function ToastHost() {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const [toast, setToast] = useState<ToastState>(null);
  useEffect(() => {
    const fn = (t: ToastState) => setToast(t);
    toastListeners.push(fn);
    return () => { toastListeners = toastListeners.filter((f) => f !== fn); };
  }, []);
  useEffect(() => {
    if (!toast) return undefined;
    const id = setTimeout(() => setToast(null), 2600);
    return () => clearTimeout(id);
  }, [toast]);
  if (!toast) return null;
  return (
    <Animated.View
      key={toast.id}
      // #297: purely informational — taps must reach the cart bar / tabs
      // beneath it, never die on the toast.
      pointerEvents="none"
      entering={reduced ? FadeIn.duration(150) : FadeInDown.springify().damping(19).stiffness(240)}
      exiting={reduced ? FadeOut.duration(120) : FadeOut.duration(200)}
      style={[s.toast, tokens.shadowLg]}
      accessibilityLiveRegion="polite"
    >
      <View style={[s.toastWell, { backgroundColor: theme.tint }]}>
        <Icon name={toast.icon} size={21} color={theme.tintInk} />
      </View>
      <AppText style={s.toastText}>{toast.message}</AppText>
    </Animated.View>
  );
}

/** Order-placed success overlay: animated check + confetti-lite. */
export function SuccessOverlay({ visible, title, subtitle, actionLabel, onAction }: {
  visible: boolean; title: string; subtitle?: string;
  actionLabel: string; onAction: () => void;
}) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  if (!visible) return null;
  return (
    <Modal transparent visible animationType={reduced ? 'none' : 'fade'} onRequestClose={onAction}>
    <View style={s.successScrim} accessibilityViewIsModal>
      <Animated.View entering={reduced ? undefined : ZoomIn.springify().damping(17).stiffness(210)} style={[s.successCard, tokens.shadowLg]}>
        <SuccessArt accent={theme.accent} />
        <AppText style={[s.title, { textAlign: 'center' }]} accessibilityRole="header">{title}</AppText>
        {subtitle ? (
          <AppText style={[s.body, { color: tokens.muted, textAlign: 'center' }]}>{subtitle}</AppText>
        ) : null}
        <View style={{ alignSelf: 'stretch' }}>
          <PrimaryButton label={actionLabel} icon="receipt-text-outline" onPress={onAction} />
        </View>
      </Animated.View>
    </View>
    </Modal>
  );
}

/** Product-grid skeleton matching the real product card (bag, name, price, ADD). */
export function SkeletonProductGrid() {
  const { t } = useT();
  return (
    <View style={{ gap: 10 }} accessibilityLabel={t('loading')}>
      {[0, 1].map((row) => (
        <View key={row} style={{ flexDirection: 'row', gap: 10 }}>
          {[0, 1].map((col) => (
            <View key={col} style={[s.productCard, tokens.shadowSm, { flex: 1 }]}>
              <SkeletonShell>
                <View style={[s.skelLine, { height: 104, width: '100%', borderRadius: 18 }]} />
                <View style={[s.skelLine, { width: '82%', height: 19 }]} />
                <View style={[s.skelLine, { width: '52%' }]} />
                <View style={s.skelPriceRow}>
                  <View style={[s.skelLine, { width: '38%', height: 22, marginBottom: 0 }]} />
                  <View style={[s.skelLine, s.skelAddPill]} />
                </View>
              </SkeletonShell>
            </View>
          ))}
        </View>
      ))}
    </View>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: tokens.bg },
  scrollContent: { padding: 14, paddingBottom: 24, gap: 12, maxWidth: 640, width: '100%', alignSelf: 'center' },
  bottomWrap: { position: 'relative' },
  bottomFade: { position: 'absolute', left: 0, right: 0, top: -BOTTOM_FADE_HEIGHT, height: BOTTOM_FADE_HEIGHT },
  bottomBar: { paddingHorizontal: 16, paddingTop: 6, paddingBottom: 16, gap: 10 },
  bottomAction: {
    flexDirection: 'row', alignItems: 'center', gap: 14, backgroundColor: '#123524',
    borderRadius: 26, padding: 12, paddingLeft: 18,
  },
  bottomTotalLabel: { fontSize: 12.5, fontWeight: '700', color: '#BFE3CB', letterSpacing: 0.6, textTransform: 'uppercase' },
  bottomTotal: { fontSize: 23, fontWeight: '800', color: '#FFFFFF', lineHeight: 30, flexShrink: 1 },

  header: {
    paddingHorizontal: 20, paddingTop: 22, paddingBottom: 30, borderRadius: 32,
    overflow: 'hidden', gap: 10,
  },
  heroRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  heroCircle: { position: 'absolute', borderRadius: 999, backgroundColor: 'rgba(255,255,255,0.13)' },
  heroCircleA: { width: 190, height: 190, right: -60, top: -90 },
  heroCircleB: { width: 110, height: 110, right: 52, top: -74, backgroundColor: 'rgba(255,176,32,0.28)' },
  bannerCircle: { width: 150, height: 150, right: -50, top: -70 },
  headerTitle: { color: '#fff', fontSize: 30, fontWeight: '800', lineHeight: 38, letterSpacing: -0.5 },
  headerSub: { fontSize: 16.5, lineHeight: 24, marginTop: 4, fontWeight: '600' },
  eyebrow: { fontSize: 12.5, fontWeight: '800', letterSpacing: 1.6, textTransform: 'uppercase', marginBottom: 5 },
  eyebrowInk: { fontSize: 12.5, fontWeight: '800', letterSpacing: 1.6, textTransform: 'uppercase', color: tokens.muted },

  primary: { minHeight: 58, borderRadius: 18, justifyContent: 'center', paddingHorizontal: 18, paddingVertical: 12 },
  primaryInner: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9 },
  primaryText: { color: '#fff', fontSize: 18, fontWeight: '800', lineHeight: 25, textAlign: 'center', flexShrink: 1 },
  secondary: {
    minHeight: 54, borderRadius: 18, borderWidth: 1.5, backgroundColor: tokens.surface,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
    paddingHorizontal: 16, paddingVertical: 10,
  },
  secondaryText: { fontSize: 17, fontWeight: '700', lineHeight: 24, textAlign: 'center', flexShrink: 1 },

  card: {
    backgroundColor: tokens.surface, borderRadius: tokens.radius, borderWidth: 1,
    borderColor: tokens.border, padding: 16, gap: 8, minHeight: tokens.minTarget,
  },
  display: { fontSize: 30, fontWeight: '800', color: tokens.ink, lineHeight: 39, letterSpacing: -0.4 },
  title: { fontSize: 20, fontWeight: '800', color: tokens.ink, lineHeight: 28, flexShrink: 1 },
  body: { fontSize: 16, color: tokens.ink, lineHeight: 24 },
  caption: { fontSize: 14, color: tokens.muted, lineHeight: 20, fontWeight: '600' },
  section: { fontSize: 20, fontWeight: '800', color: tokens.ink, lineHeight: 28, letterSpacing: -0.2 },
  sectionHeader: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 4 },
  sectionAction: { flexDirection: 'row', alignItems: 'center', minHeight: tokens.minTarget, paddingHorizontal: 6 },
  sectionActionText: { fontSize: 15.5, fontWeight: '800' },
  priceRow: { flexDirection: 'row', alignItems: 'baseline', gap: 7, flexWrap: 'wrap' },
  price: { fontSize: 21, fontWeight: '800', color: tokens.ink, lineHeight: 28, letterSpacing: -0.3 },
  priceLarge: { fontSize: 27, fontWeight: '800', color: tokens.ink, lineHeight: 34 },
  mrpStrike: { fontSize: 15, color: tokens.muted, textDecorationLine: 'line-through', fontWeight: '600' },

  chip: {
    minHeight: tokens.minTarget, borderRadius: 999, borderWidth: 1.5,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7,
    paddingHorizontal: 16, paddingVertical: 9,
  },
  chipText: { fontSize: 15.5, fontWeight: '700', color: tokens.ink, lineHeight: 22, textAlign: 'center' },
  catTile: {
    width: 84, height: 108, borderRadius: 24, borderWidth: 1.5, borderColor: tokens.border,
    backgroundColor: tokens.surface,
    // 52dp well + 6dp gap + 36dp label box + 12dp vertical padding = 106dp,
    // inside the fixed 108dp tile (#520; the old 8/10 spacing totalled 116dp
    // and relied on overflow into the padding).
    alignItems: 'center', justifyContent: 'center', gap: 6, paddingVertical: 6, paddingHorizontal: 4,
  },
  catWell: { width: 52, height: 52, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  // Fixed-height centred box: one-line and two-line labels share the same
  // visual centre across the tile row (issue #282).
  catLabelBox: { height: 36, justifyContent: 'center' },
  catLabel: { fontSize: 13.5, fontWeight: '700', color: tokens.ink, lineHeight: 18, textAlign: 'center' },

  searchBar: {
    flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: tokens.surface,
    borderRadius: 999, borderWidth: 1.5, borderColor: tokens.border,
    paddingHorizontal: 18, minHeight: 62,
  },
  searchInput: { flex: 1, fontSize: 17, color: tokens.ink, minHeight: 52, paddingVertical: 8 },
  searchClear: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center', marginRight: -12 },

  fieldLabel: { fontSize: 15.5, fontWeight: '800', color: tokens.ink, lineHeight: 22, marginBottom: 7 },
  inputWrap: {
    flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 58,
    borderWidth: 1.5, borderColor: tokens.border, borderRadius: 18,
    backgroundColor: tokens.surface, paddingHorizontal: 15,
  },
  // minWidth 0: a long Telugu placeholder must not push the eye toggle
  // (or anything after the input) off a 360px screen (#355).
  input: { flex: 1, minWidth: 0, fontSize: 17.5, color: tokens.ink, minHeight: 54, paddingVertical: 8 },
  passwordToggle: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center', marginRight: -10 },
  error: { color: tokens.danger, fontSize: 15, lineHeight: 21, marginTop: 5, fontWeight: '600' },
  otpRow: { flexDirection: 'row', gap: 8, position: 'relative' },
  otpBox: {
    // minWidth 0: web inputs otherwise refuse to shrink below their
    // default size and the row overflows the card (seen in #486 shots).
    flex: 1, minWidth: 0, height: 62, borderRadius: 16, borderWidth: 1.5, borderColor: tokens.border,
    backgroundColor: tokens.surface, alignItems: 'center', justifyContent: 'center',
  },
  otpDigit: { fontSize: 26, fontWeight: '800', color: tokens.ink, textAlign: 'center', padding: 0 },
  otpHidden: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, opacity: 0, fontSize: 26 },

  badge: {
    alignSelf: 'flex-start', flexShrink: 1, borderRadius: 999, paddingHorizontal: 11, paddingVertical: 5,
    flexDirection: 'row', alignItems: 'center', gap: 5,
  },
  badgeText: { fontSize: 13.5, fontWeight: '800', lineHeight: 19, flexShrink: 1 },
  badgeCompact: {
    alignSelf: 'stretch', justifyContent: 'center', borderRadius: 0,
    paddingHorizontal: 8, paddingVertical: 4,
  },
  badgeTextCompact: { fontSize: 12.5, lineHeight: 17 },
  notice: {
    borderRadius: 20, padding: 14, flexDirection: 'row', alignItems: 'center', gap: 12,
  },
  noticeWell: { width: 42, height: 42, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  noticeText: { flex: 1, fontSize: 15.5, lineHeight: 23, fontWeight: '600' },
  banner: {
    borderRadius: 24, padding: 14, flexDirection: 'row', alignItems: 'center', gap: 14, overflow: 'hidden',
  },
  bannerTitle: { color: '#fff', fontSize: 19, fontWeight: '800', lineHeight: 26 },
  bannerSub: { fontSize: 15, lineHeight: 22, marginTop: 3, fontWeight: '600' },
  bannerEmoji: { fontSize: 44 },
  bannerWell: {
    width: 58, height: 58, borderRadius: 20, backgroundColor: 'rgba(255,255,255,0.18)',
    alignItems: 'center', justifyContent: 'center',
  },

  stepper: {
    flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start',
    borderRadius: 999, padding: 5,
  },
  stepBtn: { width: 48, height: 48, borderRadius: 999, alignItems: 'center', justifyContent: 'center' },
  stepBtnSm: { width: 48, height: 48, borderRadius: 999, alignItems: 'center', justifyContent: 'center' },
  stepValue: { fontSize: 21, fontWeight: '800', minWidth: 44, textAlign: 'center' },
  stepValueSm: { fontSize: 18, fontWeight: '800', minWidth: 36, textAlign: 'center' },
  addWrap: { alignSelf: 'stretch' },
  addBtn: {
    minHeight: 52, width: '100%', borderRadius: 15, backgroundColor: tokens.amber,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 3, paddingHorizontal: 8,
  },
  addBtnText: { fontSize: 16, fontWeight: '800', color: tokens.ink, letterSpacing: 0.6 },
  // "View shop" / Telugu equivalent must stay on one line in a 360px
  // two-column card instead of wrapping beside the plus icon (#520).
  addBtnTextMedium: { fontSize: 14.5, fontWeight: '800', color: tokens.ink, letterSpacing: 0.2 },
  addBtnTextLong: { fontSize: 12.5, fontWeight: '800', color: tokens.ink, letterSpacing: 0.2 },
  addStepper: {
    minHeight: 52, width: '100%', borderRadius: 15, flexDirection: 'row',
    alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 4,
  },
  addStepBtn: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  addQty: { color: '#fff', fontSize: 19, fontWeight: '800', minWidth: 30, textAlign: 'center' },

  productCard: {
    backgroundColor: tokens.surface, borderRadius: 24, borderWidth: 1, borderColor: tokens.border,
    padding: 12, gap: 10, flex: 1,
  },
  productVisual: {
    height: 118, borderRadius: 20, alignItems: 'center', justifyContent: 'center', overflow: 'hidden',
  },
  productEmoji: { fontSize: 54 },
  // Badge strip below the (shrunken) bag — never over brand/grade/weight.
  productVisualBadged: { justifyContent: 'flex-start', paddingTop: 6 },
  productBadge: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  productName: { fontSize: 16.5, fontWeight: '800', color: tokens.ink, lineHeight: 23, minHeight: 46 },
  // Long catalogue names shrink inside the same reserved two-line box
  // instead of ellipsising the grade/manufacturer (#520).
  productNameMedium: { fontSize: 15, fontWeight: '800', color: tokens.ink, lineHeight: 23, minHeight: 46 },
  productNameLong: { fontSize: 14, fontWeight: '800', color: tokens.ink, lineHeight: 23, minHeight: 46 },
  productNameThreeLines: { minHeight: 69 },
  productFoot: { flexDirection: 'column', alignItems: 'stretch', gap: 8, marginTop: 'auto' },
  shopCard: {
    backgroundColor: tokens.surface, borderRadius: 24, borderWidth: 1, borderColor: tokens.border,
    padding: 16, gap: 10,
  },
  shopHead: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  shopWell: { width: 52, height: 52, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  // Reserved slots (#286): rail cards stay equal height and do not jump
  // when status pills load — 2-line name, 2-line meta, one badge row.
  shopName: { fontSize: 17.5, fontWeight: '800', color: tokens.ink, lineHeight: 24, minHeight: 48 },
  shopMeta: { minHeight: 40 },
  pillRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 7, minHeight: 29 },
  statCard: {
    backgroundColor: tokens.surface, borderRadius: 24, borderWidth: 1, borderColor: tokens.border,
    padding: 14, gap: 5, flex: 1,
  },
  statWell: { width: 48, height: 48, borderRadius: 16, alignItems: 'center', justifyContent: 'center', marginBottom: 4 },
  statValue: { fontSize: 22, fontWeight: '800', color: tokens.ink, lineHeight: 29 },
  statValueLong: { fontSize: 16.5, lineHeight: 23 },
  statLabel: { fontSize: 14.5, fontWeight: '700', color: tokens.muted, lineHeight: 20 },

  segmented: {
    flexDirection: 'row', borderRadius: 20, padding: 4, position: 'relative',
    borderWidth: 1, borderColor: tokens.border,
  },
  segmentIndicator: { position: 'absolute', left: 4, top: 4, bottom: 4, borderRadius: 16 },
  segment: {
    flex: 1, minHeight: 56, flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    gap: 6, paddingHorizontal: 5, paddingVertical: 8, zIndex: 1,
  },
  segmentText: { fontSize: 14.5, fontWeight: '800', lineHeight: 21, textAlign: 'center', flexShrink: 1 },
  toggleRow: { flexDirection: 'row', alignItems: 'center', minHeight: 60, gap: 12, paddingVertical: 6 },
  toggleLabel: { fontSize: 17, fontWeight: '800', color: tokens.ink, lineHeight: 24 },
  toggleTrack: { width: 62, height: 38, borderRadius: 999, justifyContent: 'center', paddingHorizontal: 4 },
  toggleTrackOn: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, borderRadius: 999 },
  toggleKnob: {
    width: 30, height: 30, borderRadius: 999, backgroundColor: '#fff',
    alignItems: 'center', justifyContent: 'center',
  },
  toggleIcon: { position: 'absolute', alignItems: 'center', justifyContent: 'center' },
  pulseWrap: { width: 14, height: 14, alignItems: 'center', justifyContent: 'center' },
  pulseHalo: { position: 'absolute', width: 14, height: 14, borderRadius: 999 },
  pulseCore: { width: 11, height: 11, borderRadius: 999, borderWidth: 2 },

  progressWrap: { position: 'relative', gap: 2 },
  progressTrack: {
    position: 'absolute', left: 17, top: 18, width: 4, borderRadius: 2, backgroundColor: tokens.border,
  },
  progressFill: { position: 'absolute', left: 17, top: 18, width: 4, borderRadius: 2 },
  progressRow: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 44 },
  progressDot: {
    width: 38, height: 38, borderRadius: 999, borderWidth: 2, borderColor: tokens.borderStrong,
    backgroundColor: tokens.surface, alignItems: 'center', justifyContent: 'center', zIndex: 1,
  },
  progressTodo: { width: 9, height: 9, borderRadius: 999, backgroundColor: tokens.borderStrong },
  progressLabel: { flex: 1, fontSize: 16.5, fontWeight: '600', color: tokens.ink, lineHeight: 23 },

  ticket: {
    borderRadius: 24, borderWidth: 2, borderStyle: 'dashed', padding: 20, gap: 6,
    alignItems: 'center', position: 'relative', overflow: 'hidden',
  },
  ticketNotch: {
    position: 'absolute', width: 26, height: 26, borderRadius: 999,
    backgroundColor: tokens.bg, top: '50%', marginTop: -13,
  },
  ticketNotchL: { left: -15 },
  ticketNotchR: { right: -15 },
  ticketCode: { fontSize: 44, fontWeight: '800', letterSpacing: 8, lineHeight: 54 },

  empty: { alignItems: 'center', gap: 18, paddingVertical: 30, paddingHorizontal: 18 },
  emptyInner: { alignItems: 'center', gap: 12, alignSelf: 'stretch' },
  emptyWell: {
    width: 196, height: 168, borderRadius: 44, alignItems: 'center', justifyContent: 'center',
    overflow: 'hidden',
  },
  emptyRing: { position: 'absolute', borderWidth: 2, borderRadius: 999 },
  emptyRingOuter: { width: 176, height: 176, top: -34 },
  emptyRingInner: { width: 128, height: 128, top: -10 },
  emptySun: {
    position: 'absolute', width: 22, height: 22, borderRadius: 999,
    backgroundColor: tokens.amber, top: 18, right: 26,
  },
  emptyField: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  emptyTitle: {
    fontSize: 22, fontWeight: '800', color: tokens.ink, lineHeight: 30,
    textAlign: 'center', maxWidth: 320,
  },
  emptyHint: {
    fontSize: 16, color: tokens.muted, lineHeight: 24, fontWeight: '600',
    textAlign: 'center', maxWidth: 300,
  },
  emptyAction: { alignSelf: 'stretch', maxWidth: 340, width: '100%' },
  errorBadge: {
    width: 84, height: 84, borderRadius: 999, backgroundColor: tokens.surface,
    alignItems: 'center', justifyContent: 'center',
  },
  emptyEmoji: { fontSize: 46 },
  skelShell: { overflow: 'hidden', borderRadius: 18 },
  skelBand: { position: 'absolute', top: 0, bottom: 0, left: 0 },
  skelRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  skelAvatar: { width: 52, height: 52, borderRadius: 18, backgroundColor: '#F1E4CC' },
  skelPill: { width: 104, height: 34, borderRadius: 999, marginBottom: 0 },
  skelPriceRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  skelAddPill: { width: 72, height: 38, borderRadius: 999, marginBottom: 0 },
  skelLine: { height: 17, borderRadius: 8, backgroundColor: '#F1E4CC', width: '90%', marginBottom: 10 },
  langCard: {
    // Border width reserved in both states so switching language recolours
    // the card without shifting its centred text (#327).
    minHeight: 104, borderRadius: 24, borderWidth: 2.5, alignItems: 'center', justifyContent: 'center',
    gap: 4, padding: 14, position: 'relative',
  },
  langBig: { fontSize: 25, fontWeight: '800', color: tokens.ink, lineHeight: 34 },
  langCheck: {
    position: 'absolute', top: 10, right: 10, width: 26, height: 26, borderRadius: 999,
    alignItems: 'center', justifyContent: 'center',
  },
  row: { flexDirection: 'row', gap: 10, flexWrap: 'wrap', alignItems: 'center' },
  offline: {
    backgroundColor: tokens.warnBg, padding: 12, borderRadius: 16,
    flexDirection: 'row', alignItems: 'center', gap: 9,
  },
  offlineText: { flex: 1, color: tokens.warnInk, fontSize: 15, lineHeight: 21, fontWeight: '700' },
  heroMotif: { marginHorizontal: -18, marginBottom: -10, opacity: 0.9 },
  stockTrack: { height: 8, borderRadius: 999, backgroundColor: tokens.bgWarm, overflow: 'hidden' },
  stockFill: { height: 8, width: '100%', borderRadius: 999 },
  tabBarWrap: { paddingHorizontal: 14, paddingTop: 4, paddingBottom: 12, backgroundColor: tokens.bg },
  tabBar: {
    flexDirection: 'row', backgroundColor: '#123524', borderRadius: 28,
    padding: 8, position: 'relative',
  },
  tabPill: { position: 'absolute', left: 8, top: 8, bottom: 8, borderRadius: 19 },
  tabItem: {
    flex: 1, minHeight: 56, alignItems: 'center', justifyContent: 'center', gap: 3,
    paddingVertical: 6, zIndex: 1,
  },
  tabLabel: { fontSize: 12.5, fontWeight: '700', color: '#BFE3CB', lineHeight: 17 },
  tabBadge: {
    position: 'absolute', right: -14, top: -7, minWidth: 22, height: 22, borderRadius: 999,
    alignItems: 'center', justifyContent: 'center', paddingHorizontal: 5,
    borderWidth: 2, borderColor: tokens.surface,
  },
  tabBadgeText: { color: '#fff', fontSize: 11.5, fontWeight: '800', lineHeight: 15 },
  carouselDots: { flexDirection: 'row', justifyContent: 'center', gap: 2, marginTop: 9 },
  carouselDotSlot: { width: 22, height: 8, alignItems: 'center', justifyContent: 'center' },
  carouselDot: { width: 22, height: 8, borderRadius: 999 },
  toast: {
    position: 'absolute', left: 16, right: 16, bottom: 104, zIndex: 50,
    flexDirection: 'row', alignItems: 'center', gap: 11,
    backgroundColor: tokens.ink, borderRadius: 20, padding: 13,
  },
  toastWell: { width: 40, height: 40, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  toastText: { flex: 1, color: '#fff', fontSize: 15.5, fontWeight: '700', lineHeight: 22 },
  successScrim: {
    position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, zIndex: 60,
    backgroundColor: 'rgba(26,46,31,0.55)', alignItems: 'center', justifyContent: 'center',
    padding: 22,
  },
  successCard: {
    backgroundColor: tokens.surface, borderRadius: 30, padding: 24, gap: 12,
    alignItems: 'center', width: '100%', maxWidth: 420,
  },
});

/** Where the driver is (#39): distance, rough arrival time and a map link. */
export function DriverTrackingCard({ tracking, viewer, onOpenMap, index }: {
  tracking: { heading: 'shop' | 'farmer'; ageMin: number; stale: boolean; km: number | null; etaMin: number | null };
  /** farmer sees "to you", shop sees "to the shop" / "to the farmer". */
  viewer: 'farmer' | 'shop';
  onOpenMap: () => void;
  index?: number;
}) {
  const { t } = useT();
  const km = tracking.km === null ? '' : tracking.km < 10 ? tracking.km.toFixed(1) : String(Math.round(tracking.km));
  let line: string;
  if (tracking.stale) line = t('driverLocationStale', { min: tracking.ageMin });
  else if (tracking.km === null || tracking.etaMin === null) line = t('driverLocationKnown');
  else if (tracking.heading === 'shop') line = t('driverToShopEta', { km, min: tracking.etaMin });
  else line = viewer === 'farmer'
    ? t('driverToYouEta', { km, min: tracking.etaMin })
    : t('driverToFarmerEta', { km, min: tracking.etaMin });
  return (
    <Card {...(index !== undefined ? { index } : {})}>
      <SectionTitle>{t('whereIsDriver')}</SectionTitle>
      <Body>{line}</Body>
      {!tracking.stale ? (
        <Caption>{tracking.ageMin < 1 ? t('driverLocationJustNow') : t('driverLocationAgo', { min: tracking.ageMin })}</Caption>
      ) : null}
      <SecondaryButton label={t('seeDriverOnMap')} icon="map-marker-outline" onPress={onOpenMap} />
    </Card>
  );
}

export {
  GoogleSignInButton, GoogleAccountSection, GoogleUnavailableNote, useGoogleConfig,
} from './google';
export { googleAvailability, googleClientIds, type GoogleAvailability, type GoogleClientIds } from './googleConfig';
