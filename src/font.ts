/**
 * Writing-font options for the rich editor. Raw mode stays a fixed
 * monospace source view, and code/inline-code keep their own mono stack.
 * Sizes live in styles.css keyed by `data-font-size`.
 */
export type FontId = "system" | "serif" | "mono";
export type FontSizeId = "small" | "medium" | "large";

interface FontFamilyOption {
  id: FontId;
  label: string;
}

interface FontSizeOption {
  id: FontSizeId;
  label: string;
}

export const FONT_FAMILIES: readonly FontFamilyOption[] = [
  { id: "system", label: "System Sans" },
  { id: "serif", label: "Serif" },
  { id: "mono", label: "Monospace" },
];

export const FONT_SIZES: readonly FontSizeOption[] = [
  { id: "small", label: "Small" },
  { id: "medium", label: "Medium" },
  { id: "large", label: "Large" },
];

const DEFAULT_FONT: FontId = "system";
const DEFAULT_FONT_SIZE: FontSizeId = "medium";

/** A stored value wins when it names an option; missing values keep the default. */
export function resolveFont(stored: string | null): FontId {
  if (stored === null) return DEFAULT_FONT;
  if (!FONT_FAMILIES.some((font) => font.id === stored)) {
    throw new Error(`Unknown font: ${stored}`);
  }
  return stored as FontId;
}

export function resolveFontSize(stored: string | null): FontSizeId {
  if (stored === null) return DEFAULT_FONT_SIZE;
  if (!FONT_SIZES.some((size) => size.id === stored)) {
    throw new Error(`Unknown font size: ${stored}`);
  }
  return stored as FontSizeId;
}
