// RythuLink design system v3 — "warm harvest" consumer polish.
// Custom typography (Jakarta + Noto Telugu via AppText), SVG illustrations,
// animated tab bar / promo carousel / toast, gradient heroes, pastel tiles,
// spring press feedback, staggered entrances, morphing ADD steppers.
// Animation rules: transform/opacity only, springs, reduced-motion respected,
// no blur / no heavy images — 60fps on low-cost Android. Icons always paired
// with text labels; targets >=48dp; see docs/UX_FLOW.md.
import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import {
  KeyboardAvoidingView, Modal, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View,
  type StyleProp, type TextProps, type ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import Animated, {
  FadeIn, FadeInDown, LinearTransition, ZoomIn,
  useAnimatedStyle, useReducedMotion, useSharedValue,
  withRepeat, withSequence, withSpring, withTiming,
} from 'react-native-reanimated';
import { useLangStore, useT } from '@rythulink/i18n';
import { tokens, type AccentName, type Theme } from './tokens-only';
import { EmptyArt, FieldMotif, ProductArt, ProductBag, SuccessArt } from './illustrations';

export { BarChart, EmptyArt, FieldMotif, ProductArt, ProductBag, RouteArt, SuccessArt } from './illustrations';
export { useAppFonts } from './fonts';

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
export function AnimatedPressable({ children, onPress, disabled, style, accessibilityLabel, testID, scaleTo = 0.97 }: {
  children: React.ReactNode; onPress?: () => void; disabled?: boolean;
  style?: StyleProp<ViewStyle>; accessibilityLabel?: string; testID?: string; scaleTo?: number;
}) {
  const reduced = useReducedMotion();
  const scale = useSharedValue(1);
  const anim = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));
  return (
    <Animated.View style={[anim, style]}>
      <Pressable
        testID={testID} accessibilityRole="button" accessibilityLabel={accessibilityLabel}
        accessibilityState={{ disabled: !!disabled }} disabled={disabled}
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
  const contentStyle = [s.scrollContent, { paddingTop: 14 }];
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

export function PrimaryButton({ label, onPress, disabled, testID, icon, tone }: {
  label: string; onPress?: () => void; disabled?: boolean; testID?: string;
  icon?: IconName; tone?: 'accent' | 'amber';
}) {
  const theme = useTheme();
  const inner = (
    <View style={[s.primaryInner, disabled && { opacity: 0.45 }]}>
      {icon ? <Icon name={icon} size={22} color={tone === 'amber' ? tokens.ink : '#fff'} /> : null}
      <AppText style={[s.primaryText, tone === 'amber' && { color: tokens.ink }]}>{label}</AppText>
    </View>
  );
  return (
    <AnimatedPressable testID={testID} accessibilityLabel={label} disabled={disabled} onPress={onPress}>
      {tone === 'amber'
        ? <View style={[s.primary, { backgroundColor: tokens.amber }, tokens.shadow]}>{inner}</View>
        : (
          <LinearGradient colors={[...theme.button]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }}
            style={[s.primary, tokens.shadow, { shadowColor: theme.accent }]}>
            {inner}
          </LinearGradient>
        )}
    </AnimatedPressable>
  );
}

export function SecondaryButton({ label, onPress, danger, icon, disabled }: {
  label: string; onPress?: () => void; danger?: boolean; icon?: IconName; disabled?: boolean;
}) {
  const theme = useTheme();
  const color = danger ? tokens.danger : theme.accent;
  return (
    <AnimatedPressable accessibilityLabel={label} disabled={disabled} onPress={onPress}>
      <View style={[s.secondary, disabled && { opacity: 0.45 }, { borderColor: danger ? '#F3C2BE' : tokens.borderStrong }, tokens.shadowSm]}>
        {icon ? <Icon name={icon} size={21} color={color} /> : null}
        <AppText style={[s.secondaryText, { color }]}>{label}</AppText>
      </View>
    </AnimatedPressable>
  );
}

export function Card({ children, onPress, style, index }: {
  children: React.ReactNode; onPress?: () => void; style?: StyleProp<ViewStyle>; index?: number;
}) {
  const inner = <View style={[s.card, tokens.shadowSm, style]}>{children}</View>;
  const wrapped = onPress
    ? <AnimatedPressable onPress={onPress} scaleTo={0.985}>{inner}</AnimatedPressable>
    : inner;
  return index === undefined ? wrapped : <FadeInView index={index}>{wrapped}</FadeInView>;
}

export const Display = ({ children }: { children: React.ReactNode }) => <AppText style={s.display}>{children}</AppText>;
export const Title = ({ children }: { children: React.ReactNode }) => <AppText style={s.title}>{children}</AppText>;
export const Body = ({ children, muted, bold }: { children: React.ReactNode; muted?: boolean; bold?: boolean }) => (
  <AppText style={[s.body, muted && { color: tokens.muted }, bold && { fontWeight: '700' }]}>{children}</AppText>
);
export const Caption = ({ children }: { children: React.ReactNode }) => <AppText style={s.caption}>{children}</AppText>;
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

export function Chip({ label, selected, onPress, icon, disabled }: {
  label: string; selected?: boolean; onPress?: () => void; icon?: IconName; disabled?: boolean;
}) {
  const theme = useTheme();
  return (
    <AnimatedPressable accessibilityLabel={label} onPress={onPress} disabled={disabled} scaleTo={0.95}>
      <View style={[
        s.chip, tokens.shadowSm, disabled && { opacity: 0.5 },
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
    <AnimatedPressable accessibilityLabel={label} onPress={onPress} scaleTo={0.93}>
      <View style={[s.catTile, tokens.shadowSm, selected && { borderColor: '#123524', backgroundColor: '#123524' }]}>
        <View style={[s.catWell, { backgroundColor: p.bg }]}>
          <Icon name={icon} size={28} color={p.ink} />
        </View>
        <AppText style={[s.catLabel, selected && { color: '#FFFFFF' }]} numberOfLines={2}>{label}</AppText>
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
  const fontFamily = useFontFamily('semibold');
  const [focused, setFocused] = useState(false);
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
          secureTextEntry={props.secureTextEntry} autoCapitalize={props.autoCapitalize}
          onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
          style={[s.input, { fontFamily }]}
        />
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

export function Badge({ label, tone = 'ok', icon }: {
  label: string; tone?: 'ok' | 'warn' | 'danger' | 'neutral' | 'amber'; icon?: IconName;
}) {
  const theme = useTheme();
  const map = {
    ok: [tokens.okBg, tokens.okInk], warn: [tokens.warnBg, tokens.warnInk],
    danger: [tokens.dangerBg, tokens.danger], neutral: [theme.tint, theme.tintInk],
    amber: ['#FFF0C9', tokens.amberInk],
  } as const;
  const [bg, fg] = map[tone];
  return (
    <View style={[s.badge, { backgroundColor: bg }]}>
      {icon ? <Icon name={icon} size={15} color={fg} /> : null}
      <AppText style={[s.badgeText, { color: fg }]}>{label}</AppText>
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

/** Number stepper with bounce on change. Buttons are 48dp circles. */
export function Stepper({ value, onChange, min = 0, max = 999, compact }: {
  value: number; onChange: (v: number) => void; min?: number; max?: number; compact?: boolean;
}) {
  const { t } = useT();
  const theme = useTheme();
  const reduced = useReducedMotion();
  const btn = (delta: number, icon: IconName, a11y: string) => (
    <AnimatedPressable
      accessibilityLabel={a11y} scaleTo={0.88}
      onPress={() => onChange(Math.min(max, Math.max(min, value + delta)))}
    >
      <View style={[compact ? s.stepBtnSm : s.stepBtn, { backgroundColor: theme.accent }]}>
        <Icon name={icon} size={compact ? 20 : 24} color="#fff" />
      </View>
    </AnimatedPressable>
  );
  return (
    <View style={[s.stepper, { backgroundColor: theme.tint }]}>
      {btn(-1, 'minus', t('decreaseQty'))}
      <Animated.View key={value} entering={reduced ? undefined : ZoomIn.springify().damping(13).stiffness(320)}>
        <AppText style={[compact ? s.stepValueSm : s.stepValue, { color: theme.tintInk }]} accessibilityLabel={String(value)}>
          {value}
        </AppText>
      </Animated.View>
      {btn(1, 'plus', t('increaseQty'))}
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
  return (
    <View style={s.addWrap}>
      {qty <= 0 ? (
        <AnimatedPressable accessibilityLabel={addLabel} disabled={disabled} onPress={onAdd} scaleTo={0.92}>
          <View style={[s.addBtn, tokens.shadowSm, disabled && { opacity: 0.45 }]}>
            <AppText style={s.addBtnText}>{addLabel}</AppText>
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
    </View>
  );
}

/** Grid product card: pastel visual, price emphasis, morphing ADD. */
export function ProductCard({ name, emoji, category, seed, pastel = 0, brand, grade, weightKg, priceLabel, mrpLabel, perLabel, badge, savingsLabel, qty, addLabel, onAdd, onQtyChange, onPress, index, disabled }: {
  name: string; emoji?: string; category?: string; seed?: number; pastel?: number;
  brand?: string; grade?: string; weightKg?: number;
  priceLabel: string; mrpLabel?: string; perLabel?: string; badge?: React.ReactNode;
  savingsLabel?: string; qty: number; addLabel: string;
  onAdd: () => void; onQtyChange: (qty: number) => void; onPress?: () => void;
  index?: number; disabled?: boolean;
}) {
  const p = tokens.pastels[pastel % tokens.pastels.length]!;
  return (
      <View style={[s.productCard, tokens.shadowSm]}>
        <AnimatedPressable accessibilityLabel={name} onPress={onPress} scaleTo={0.98}>
          <View style={[s.productVisual, { backgroundColor: p.bg }]}>
            {brand || grade
              ? <ProductBag brand={brand} grade={grade} weightKg={weightKg} size={104} />
              : category
                ? <ProductArt category={category} seed={seed ?? pastel} size={104} />
                : <AppText style={s.productEmoji}>{emoji}</AppText>}
            {badge ? <View style={s.productBadge}>{badge}</View> : null}
          </View>
          <AppText style={s.productName} numberOfLines={2}>{name}</AppText>
          {savingsLabel ? <SavingsBadge label={savingsLabel} /> : null}
        </AnimatedPressable>
        <View style={s.productFoot}>
          <View style={{ flex: 1 }}>
            <PriceTag price={priceLabel} {...(mrpLabel ? { mrp: mrpLabel } : {})} />
            {perLabel ? <Caption>{perLabel}</Caption> : null}
          </View>
          <AddButton qty={qty} addLabel={addLabel} onAdd={onAdd} onChange={onQtyChange} disabled={disabled} />
        </View>
      </View>
  );
}

/** Horizontal shop card for home rails / comparison lists. */
export function ShopCard({ name, meta, pills, priceLabel, onPress, index, width }: {
  name: string; meta: string; pills?: React.ReactNode; priceLabel?: string;
  onPress?: () => void; index?: number; width?: number;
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
          <AppText style={s.caption} numberOfLines={2}>{meta}</AppText>
        </View>
        <Icon name="chevron-right" size={22} color={tokens.muted} />
      </View>
      {pills ? <View style={s.pillRow}>{pills}</View> : null}
      {priceLabel ? <AppText style={s.price}>{priceLabel}</AppText> : null}
    </View>
  );
  const wrapped = onPress
    ? <AnimatedPressable accessibilityLabel={name} onPress={onPress} scaleTo={0.98}>{inner}</AnimatedPressable>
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
  useEffect(() => {
    x.value = reduced ? idx * segW : withSpring(idx * segW, SPRING_SOFT);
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
export function ToggleRow({ label, value, onChange, sub }: {
  label: string; value: boolean; onChange: (v: boolean) => void; sub?: string;
}) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const x = useSharedValue(value ? 26 : 0);
  useEffect(() => { x.value = reduced ? (value ? 26 : 0) : withSpring(value ? 26 : 0, SPRING); }, [value, reduced, x]);
  const knob = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }] }));
  return (
    <Pressable
      accessibilityRole="switch" accessibilityState={{ checked: value }} accessibilityLabel={label}
      onPress={() => { haptic(); onChange(!value); }} style={s.toggleRow}
    >
      <View style={{ flex: 1 }}>
        <AppText style={s.toggleLabel}>{label}</AppText>
        {sub ? <Caption>{sub}</Caption> : null}
      </View>
      <View style={[s.toggleTrack, { backgroundColor: value ? theme.accent : '#D8CBB2' }]}>
        <Animated.View style={[s.toggleKnob, tokens.shadowSm, knob]}>
          <Icon name={value ? 'check' : 'close'} size={16} color={value ? theme.accent : tokens.muted} />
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
  const fill = useSharedValue(0);
  useEffect(() => {
    fill.value = reduced ? frac : withTiming(frac, { duration: 700 });
  }, [frac, reduced, fill]);
  const fillStyle = useAnimatedStyle(() => ({ height: Math.max(0, (height - 36) * fill.value) }));
  return (
    <View style={s.progressWrap} onLayout={(e) => setHeight(e.nativeEvent.layout.height)}>
      <View style={[s.progressTrack, { height: Math.max(0, height - 36) }]} />
      <Animated.View style={[s.progressFill, { backgroundColor: theme.accent }, fillStyle]} />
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
        <View style={{ flex: 1 }}>
          {totalLabel ? <AppText style={s.bottomTotalLabel} numberOfLines={2}>{totalLabel}</AppText> : null}
          <AppText style={s.bottomTotal} numberOfLines={1}>{totalValue}</AppText>
        </View>
      ) : null}
      <View style={{ flex: totalValue ? 1.2 : 1 }}>
        <PrimaryButton label={actionLabel} onPress={onAction} disabled={disabled} {...(icon ? { icon } : {})} />
      </View>
    </View>
  );
}

export function EmptyState({ title, hint, emoji, kind = 'basket' }: {
  title: string; hint?: string; emoji?: string; kind?: 'basket' | 'search' | 'truck';
}) {
  const theme = useTheme();
  const artKind = emoji === '🔍' ? 'search' : emoji === '🛺' ? 'truck' : kind;
  const reduced = useReducedMotion();
  return (
    <Animated.View entering={reduced ? undefined : FadeInDown.springify().damping(20)} style={s.empty}>
      <View style={[s.emptyWell, { backgroundColor: theme.tint }]}>
        <EmptyArt kind={artKind} size={96} />
      </View>
      <Title>{title}</Title>
      {hint ? <AppText style={[s.body, { color: tokens.muted, textAlign: 'center' }]}>{hint}</AppText> : null}
    </Animated.View>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  const { t } = useT();
  return (
    <View style={s.empty}>
      <View style={[s.emptyWell, { backgroundColor: tokens.dangerBg }]}>
        <Icon name="alert-circle-outline" size={38} color={tokens.danger} />
      </View>
      <Body>{message}</Body>
      {onRetry ? <SecondaryButton label={t('retry')} icon="refresh" onPress={onRetry} /> : null}
    </View>
  );
}

/**
 * One shared loading pulse for every skeleton (issue #339): opacity only,
 * a single repeating animation per skeleton block, and fully static when
 * the user prefers reduced motion. A static grid looked frozen during a
 * backend cold-start wake on the farmer home screen.
 */
function useSkeletonShimmer() {
  const reduced = useReducedMotion();
  const opacity = useSharedValue(0.45);
  useEffect(() => {
    if (reduced) return;
    opacity.value = withRepeat(withSequence(
      withTiming(0.9, { duration: 650 }), withTiming(0.45, { duration: 650 }),
    ), -1);
  }, [reduced, opacity]);
  return useAnimatedStyle(() => ({ opacity: opacity.value }));
}

export function SkeletonCard() {
  const { t } = useT();
  const shimmer = useSkeletonShimmer();
  return (
    <View style={[s.card, tokens.shadowSm]} accessibilityLabel={t('loading')}>
      <Animated.View style={shimmer}>
        <View style={[s.skelLine, { width: '55%', height: 22 }]} />
        <View style={[s.skelLine, { width: '85%' }]} />
        <View style={[s.skelLine, { width: '40%' }]} />
      </Animated.View>
    </View>
  );
}

/** Big selectable language cards (first screen + settings). */
export function LanguagePicker() {
  const { t } = useT();
  const theme = useTheme();
  const lang = useLangStore((s) => s.lang);
  const setLang = useLangStore((s) => s.setLang);
  const card = (key: 'en' | 'te', big: string, label: string) => {
    const selected = lang === key;
    return (
      <View style={{ flex: 1 }}>
        <AnimatedPressable accessibilityLabel={label} onPress={() => setLang(key)} scaleTo={0.96}>
          <View style={[
            s.langCard, tokens.shadowSm,
            selected
              ? { backgroundColor: theme.tint, borderColor: theme.accent, borderWidth: 2.5 }
              : { backgroundColor: tokens.surface, borderColor: tokens.border },
          ]}>
            <AppText style={[s.langBig, selected && { color: theme.accent }]}>{big}</AppText>
            <AppText style={s.caption}>{label}</AppText>
            {selected ? (
              <View style={[s.langCheck, { backgroundColor: theme.accent }]}>
                <Icon name="check" size={15} color="#fff" />
              </View>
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

/** "Save ₹30 vs MRP" pill — consumer-app savings cue, AA amber ink. */
export function SavingsBadge({ label }: { label: string }) {
  return <Badge label={label} tone="amber" icon="tag-outline" />;
}

/** Animated stock-level bar; turns amber/red as stock runs low. */
export function StockBar({ qty, max = 50, label }: { qty: number; max?: number; label: string }) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const pct = Math.min(1, Math.max(0, qty / Math.max(1, max)));
  const w = useSharedValue(reduced ? pct : 0);
  useEffect(() => {
    w.value = reduced ? pct : withSpring(pct, SPRING_SOFT);
  }, [pct, reduced, w]);
  const fill = useAnimatedStyle(() => ({ width: `${Math.max(3, w.value * 100)}%` }));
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
  useEffect(() => {
    x.value = reduced ? idx * tabW : withSpring(idx * tabW, SPRING_SOFT);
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
          <View
            key={slide.title}
            style={[
              s.carouselDot,
              i === page
                ? { width: 22, backgroundColor: theme.accent }
                : { width: 8, backgroundColor: tokens.borderStrong },
            ]}
          />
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
      entering={reduced ? FadeIn.duration(150) : FadeInDown.springify().damping(19).stiffness(240)}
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

/** Product-grid skeleton matching the home layout (shimmer). */
export function SkeletonProductGrid() {
  const { t } = useT();
  const shimmer = useSkeletonShimmer();
  return (
    <View style={{ gap: 10 }} accessibilityLabel={t('loading')}>
      {[0, 1].map((row) => (
        <View key={row} style={{ flexDirection: 'row', gap: 10 }}>
          {[0, 1].map((col) => (
            <View key={col} style={[s.productCard, tokens.shadowSm, { flex: 1 }]}>
              <Animated.View style={shimmer}>
                <View style={[s.skelLine, { height: 88, width: '100%' }]} />
                <View style={[s.skelLine, { width: '80%' }]} />
                <View style={[s.skelLine, { width: '45%', marginBottom: 0 }]} />
              </Animated.View>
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
  bottomFade: { position: 'absolute', left: 0, right: 0, top: -28, height: 28 },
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
  heroCircleB: { width: 110, height: 110, right: 46, bottom: -70, backgroundColor: 'rgba(255,176,32,0.28)' },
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
    alignItems: 'center', justifyContent: 'center', gap: 8, paddingVertical: 10, paddingHorizontal: 4,
  },
  catWell: { width: 52, height: 52, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  catLabel: { fontSize: 13.5, fontWeight: '700', color: tokens.ink, lineHeight: 18, textAlign: 'center', minHeight: 36 },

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
  input: { flex: 1, fontSize: 17.5, color: tokens.ink, minHeight: 54, paddingVertical: 8 },
  error: { color: tokens.danger, fontSize: 15, lineHeight: 21, marginTop: 5, fontWeight: '600' },
  otpRow: { flexDirection: 'row', gap: 8, position: 'relative' },
  otpBox: {
    flex: 1, height: 62, borderRadius: 16, borderWidth: 1.5, borderColor: tokens.border,
    backgroundColor: tokens.surface, alignItems: 'center', justifyContent: 'center',
  },
  otpDigit: { fontSize: 26, fontWeight: '800', color: tokens.ink, textAlign: 'center', padding: 0 },
  otpHidden: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, opacity: 0, fontSize: 26 },

  badge: {
    alignSelf: 'flex-start', flexShrink: 1, borderRadius: 999, paddingHorizontal: 11, paddingVertical: 5,
    flexDirection: 'row', alignItems: 'center', gap: 5,
  },
  badgeText: { fontSize: 13.5, fontWeight: '800', lineHeight: 19, flexShrink: 1 },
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
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 3, paddingHorizontal: 14,
  },
  addBtnText: { fontSize: 16, fontWeight: '800', color: tokens.ink, letterSpacing: 0.6 },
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
  productBadge: { position: 'absolute', left: 8, top: 8 },
  productName: { fontSize: 16.5, fontWeight: '800', color: tokens.ink, lineHeight: 23, minHeight: 46 },
  productFoot: { flexDirection: 'column', alignItems: 'stretch', gap: 8, marginTop: 'auto' },
  shopCard: {
    backgroundColor: tokens.surface, borderRadius: 24, borderWidth: 1, borderColor: tokens.border,
    padding: 16, gap: 10,
  },
  shopHead: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  shopWell: { width: 52, height: 52, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  shopName: { fontSize: 17.5, fontWeight: '800', color: tokens.ink, lineHeight: 24 },
  pillRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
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
  toggleKnob: {
    width: 30, height: 30, borderRadius: 999, backgroundColor: '#fff',
    alignItems: 'center', justifyContent: 'center',
  },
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

  empty: { alignItems: 'center', gap: 10, paddingVertical: 34, paddingHorizontal: 18 },
  emptyWell: { width: 128, height: 108, borderRadius: 30, alignItems: 'center', justifyContent: 'center' },
  emptyEmoji: { fontSize: 46 },
  skelLine: { height: 17, borderRadius: 8, backgroundColor: '#F1E4CC', width: '90%', marginBottom: 10 },
  langCard: {
    minHeight: 104, borderRadius: 24, alignItems: 'center', justifyContent: 'center',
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
  stockFill: { height: 8, borderRadius: 999 },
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
  carouselDots: { flexDirection: 'row', justifyContent: 'center', gap: 6, marginTop: 9 },
  carouselDot: { height: 8, borderRadius: 999 },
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
