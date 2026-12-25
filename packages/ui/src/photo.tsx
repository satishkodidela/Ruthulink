// A photo from the server or the camera, for slow phones: a quiet box while it
// loads, and a tap to try again when it doesn't, never a blank hole (#803).
import React, { useState } from 'react';
import { Image, View } from 'react-native';
import { AnimatedPressable, AppText, Icon } from './index';
import { tokens } from './tokens-only';

export function PhotoFrame({ uri, label, failedLabel, height = 200, width, contain, onPress }: {
  uri: string;
  /** What a screen reader says for the photo. */
  label: string;
  failedLabel: string;
  height?: number; width?: number;
  /** Show the whole photo instead of filling the box. */
  contain?: boolean;
  onPress?: () => void;
}) {
  // Failure belongs to one address: a new photo starts clean.
  const [failed, setFailed] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const box = {
    height, width, borderRadius: 18, overflow: 'hidden' as const,
    backgroundColor: tokens.bgWarm, alignItems: 'center' as const, justifyContent: 'center' as const,
  };
  if (failed === uri) {
    return (
      <AnimatedPressable accessibilityLabel={failedLabel}
        onPress={() => { setFailed(null); setAttempt((n) => n + 1); }}>
        <View style={[box, { padding: 10, gap: 6 }]}>
          <Icon name="image-off-outline" size={26} color={tokens.muted} />
          <AppText style={{ color: tokens.ink, textAlign: 'center', fontSize: 13 }}>{failedLabel}</AppText>
        </View>
      </AnimatedPressable>
    );
  }
  const picture = (
    <View style={box}>
      <Image key={`${uri}#${attempt}`} source={{ uri }}
        accessible={!onPress} accessibilityRole="image" accessibilityLabel={label}
        resizeMode={contain ? 'contain' : 'cover'} style={{ width: '100%', height: '100%' }}
        onError={() => setFailed(uri)} />
    </View>
  );
  return onPress
    ? <AnimatedPressable accessibilityLabel={label} onPress={onPress}>{picture}</AnimatedPressable>
    : picture;
}
