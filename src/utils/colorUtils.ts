const parseHex = (raw: string): [number, number, number] | null => {
  const cleaned = raw.trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(cleaned)) {
    return [
      parseInt(cleaned[0] + cleaned[0], 16),
      parseInt(cleaned[1] + cleaned[1], 16),
      parseInt(cleaned[2] + cleaned[2], 16),
    ];
  }
  if (/^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(cleaned)) {
    return [
      parseInt(cleaned.substring(0, 2), 16),
      parseInt(cleaned.substring(2, 4), 16),
      parseInt(cleaned.substring(4, 6), 16),
    ];
  }
  return null;
};

const parseRgb = (raw: string): [number, number, number] | null => {
  const matches = raw
    .trim()
    .match(
      /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*[\d.]+)?\s*\)$/i,
    );
  if (!matches) {
    return null;
  }
  return [Number(matches[1]), Number(matches[2]), Number(matches[3])];
};

const parseColor = (raw: string): [number, number, number] | null =>
  /^\s*rgba?\(/i.test(raw) ? parseRgb(raw) : parseHex(raw);

/**
 * Converts a hex color to RGBA
 */
export const hexToRGBA = (hex: string, alpha: number = 1): string => {
  if (!hex || typeof hex !== 'string') {
    return `rgba(0, 0, 0, ${alpha})`; // Default to black
  }

  const rgb = parseHex(hex);
  if (!rgb) {
    return `rgba(0, 0, 0, ${alpha})`;
  }

  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha})`;
};

/**
 * Applies opacity to a color (works with hex, rgb, and rgba)
 */
export const withOpacity = (color: string, opacity: number): string => {
  if (!color || typeof color !== 'string') {
    return `rgba(0, 0, 0, ${opacity})`; // Default to black with opacity
  }

  const trimmed = color.trim();
  if (/^rgba?\(/i.test(trimmed)) {
    const rgb = parseRgb(trimmed);
    if (!rgb) {
      return `rgba(0, 0, 0, ${opacity})`;
    }
    return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${opacity})`;
  }
  return hexToRGBA(trimmed, opacity);
};

/**
 * Determines if a color is light or dark
 */
export const isLightColor = (color: string): boolean => {
  if (!color || typeof color !== 'string') {
    return true; // Default to light for undefined colors
  }

  const rgb = parseColor(color);
  if (!rgb) {
    return true; // Default to light for unknown or invalid formats
  }

  const [r, g, b] = rgb;
  // Calculate relative luminance
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.5;
};

/**
 * Gets a contrasting color (black or white) based on background
 */
export const getContrastColor = (backgroundColor: string): string => {
  if (!backgroundColor || typeof backgroundColor !== 'string') {
    return '#FFFFFF'; // Default to white for undefined backgrounds
  }
  return isLightColor(backgroundColor) ? '#000000' : '#FFFFFF';
};

/**
 * The color halfway between 2 colors; the first one when either is unknown
 */
export const mixColors = (first: string, second: string): string => {
  const a = parseColor(first);
  const b = parseColor(second);
  if (!a || !b) {
    return first;
  }
  const [red, green, blue] = a.map((part, i) => Math.round((part + b[i]) / 2));
  return `rgb(${red}, ${green}, ${blue})`;
};

/**
 * MD3 state layer opacity values
 */
export const stateLayerOpacity = {
  hover: 0.08,
  focus: 0.12,
  pressed: 0.12,
  dragged: 0.16,
} as const;

/**
 * Creates a state layer color based on the type of state
 */
export const createStateLayer = (
  baseColor: string,
  state: keyof typeof stateLayerOpacity,
): string => {
  return withOpacity(baseColor, stateLayerOpacity[state]);
};
