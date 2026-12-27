import React, { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { useThemedStyles, type PresentationTheme } from '@shared/theme';
import Button from './Button';
import InputField from './InputField';
import ModalSheet from './ModalSheet';
import Slider from './Slider';

const PRESET_COLORS = [
  '#FFFFFF', '#000000', '#1A1A1A', '#1C1C1E', '#34475A', '#666666', '#8E8E93', '#3A9BEF',
  '#FF3B30', '#FF9500', '#95EC69', '#AF52DE', '#5856D6', '#FF2D55', '#00C7BE', '#FFFDF4',
];
const HUE_COLORS = ['#FF0000', '#FFFF00', '#00FF00', '#00FFFF', '#0000FF', '#FF00FF', '#FF0000'] as const;

type HslColor = { hue: number; saturation: number; lightness: number };

function normalizeHex(input: string): string | null {
  const digits = input.trim().replace(/^#/, '').toUpperCase();
  if (/^[0-9A-F]{6}$/.test(digits)) return `#${digits}`;
  if (/^[0-9A-F]{3}$/.test(digits)) return `#${digits.replace(/./g, (digit) => digit.repeat(2))}`;
  return null;
}

function hexToHsl(hex: string): HslColor {
  const value = parseInt(hex.slice(1), 16);
  const red = (value >> 16) / 255;
  const green = ((value >> 8) & 255) / 255;
  const blue = (value & 255) / 255;
  const min = Math.min(red, green, blue);
  const max = Math.max(red, green, blue);
  const delta = max - min;
  const lightness = (max + min) / 2;
  if (delta === 0) return { hue: 0, saturation: 0, lightness: lightness * 100 };

  const saturation = delta / (1 - Math.abs(2 * lightness - 1));
  let sector = (red - green) / delta + 4;
  if (max === red) sector = (green - blue) / delta;
  else if (max === green) sector = (blue - red) / delta + 2;
  return { hue: (sector * 60 + 360) % 360, saturation: saturation * 100, lightness: lightness * 100 };
}

function hslToHex({ hue, saturation, lightness }: HslColor): string {
  const middle = lightness / 100;
  const amplitude = saturation / 100 * Math.min(middle, 1 - middle);
  const channel = (offset: number) => {
    const phase = (offset + hue / 30) % 12;
    const value = middle - amplitude * Math.max(-1, Math.min(phase - 3, 9 - phase, 1));
    return Math.round(255 * value).toString(16).padStart(2, '0');
  };
  return `#${channel(0)}${channel(8)}${channel(4)}`.toUpperCase();
}

export interface ColorPickerModalProps {
  visible: boolean;
  title: string;
  currentColor: string;
  defaultColor: string;
  onClose: () => void;
  /** 应用时提交规范化的 #RRGGBB 色号。 */
  onConfirm: (color: string) => void;
  onReset?: (() => void) | null;
}

const createStyles = (theme: PresentationTheme) => StyleSheet.create({
  body: { flexShrink: 1 },
  scroll: { flexGrow: 0 },
  content: { padding: theme.spacing.lg, gap: theme.spacing.md },
  presetGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.spacing.sm },
  presetSwatch: {
    width: 34,
    height: 34,
    borderRadius: theme.radius.sm,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border.default,
  },
  selected: { borderWidth: 2, borderColor: theme.colors.brand.primary },
  sliderRow: { flexDirection: 'row', alignItems: 'center', gap: theme.spacing.sm },
  sliderLabel: { color: theme.colors.text.secondary, fontSize: 13, minWidth: 42 },
  slider: { flex: 1 },
  inputRow: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.spacing.sm },
  preview: { width: 44, height: 44 },
  field: { flex: 1, marginBottom: 0 },
  actions: { flexDirection: 'row', gap: theme.spacing.sm },
  apply: { flex: 1 },
});

export default function ColorPickerModal({
  visible, title, currentColor, defaultColor, onClose, onConfirm, onReset,
}: ColorPickerModalProps) {
  const styles = useThemedStyles(createStyles);
  const [hexInput, setHexInput] = useState(currentColor);
  // 无彩色的 Hex 不携带色相，拖动时保留滑条值，调整饱和度后才能沿用所选色相。
  const [hsl, setHsl] = useState(() => hexToHsl(normalizeHex(currentColor) ?? normalizeHex(defaultColor) ?? '#000000'));

  useEffect(() => {
    if (!visible) return;
    setHexInput(currentColor);
    setHsl(hexToHsl(normalizeHex(currentColor) ?? normalizeHex(defaultColor) ?? '#000000'));
  }, [visible, currentColor, defaultColor]);

  const hex = normalizeHex(hexInput);
  const color = hex ?? hslToHex(hsl);

  function changeHex(input: string) {
    setHexInput(input);
    const parsed = normalizeHex(input);
    if (parsed) setHsl(hexToHsl(parsed));
  }

  function renderSlider(label: string, channel: keyof HslColor, max: number, colors: React.ComponentProps<typeof LinearGradient>['colors']) {
    return (
      <View style={styles.sliderRow}>
        <Text style={styles.sliderLabel}>{label}</Text>
        <Slider
          style={styles.slider}
          accessibilityLabel={label}
          value={Math.round(hsl[channel])}
          min={0}
          max={max}
          step={1}
          trackContent={<LinearGradient colors={colors} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={StyleSheet.absoluteFill} />}
          onValueChange={(value) => {
            const next = { ...hsl, [channel]: value };
            setHsl(next);
            setHexInput(hslToHex(next));
          }}
        />
      </View>
    );
  }

  return (
    <ModalSheet visible={visible} onClose={onClose} title={title}>
      <GestureHandlerRootView style={styles.body} pointerEvents={visible ? 'auto' : 'none'}>
        <ScrollView style={styles.scroll} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <View style={styles.presetGrid}>
            {PRESET_COLORS.map((preset) => (
              <TouchableOpacity
                key={preset}
                style={[styles.presetSwatch, { backgroundColor: preset }, hex === preset && styles.selected]}
                activeOpacity={0.7}
                accessibilityRole="button"
                accessibilityLabel={preset}
                accessibilityState={{ selected: hex === preset }}
                onPress={() => changeHex(preset)}
              />
            ))}
          </View>
          <View>
            {renderSlider('色相', 'hue', 360, HUE_COLORS)}
            {renderSlider('饱和度', 'saturation', 100, [
              hslToHex({ ...hsl, saturation: 0 }),
              hslToHex({ ...hsl, saturation: 100 }),
            ])}
            {renderSlider('亮度', 'lightness', 100, ['#000000', hslToHex({ ...hsl, lightness: 50 }), '#FFFFFF'])}
          </View>
          <View style={styles.inputRow}>
            <View style={[styles.presetSwatch, styles.preview, { backgroundColor: color }]} />
            <InputField
              style={styles.field}
              value={hexInput}
              onChangeText={changeHex}
              placeholder="#RRGGBB"
              autoCapitalize="characters"
              autoCorrect={false}
              error={!hex && hexInput.length > 0 ? '请输入 3 位或 6 位的 Hex 色号' : undefined}
            />
          </View>
          <View style={styles.actions}>
            {onReset && <Button title="恢复默认" variant="secondary" onPress={() => { onReset(); onClose(); }} />}
            <Button
              title="应用"
              style={styles.apply}
              disabled={!hex || hex === normalizeHex(currentColor)}
              onPress={() => { if (hex) { onConfirm(hex); onClose(); } }}
            />
          </View>
        </ScrollView>
      </GestureHandlerRootView>
    </ModalSheet>
  );
}
