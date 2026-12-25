export interface LabPalette {
  id: string;
  label: string;
  /** Background first, then foregrounds. */
  colors: readonly string[];
}

export const LIGHT: LabPalette = {
  id: 'light',
  label: 'Light',
  colors: ['#f7f1e5', '#d9482b', '#1f4e79', '#e9a820', '#2f7d5b', '#8c4a7d', '#f08a70', '#22262e'],
};

export const DARK: LabPalette = {
  id: 'dark',
  label: 'Dark',
  colors: ['#14161f', '#f2c14e', '#5bc0be', '#f0776c', '#a58bea', '#8fd18a', '#f4ead5', '#4a7fd0'],
};

export const TWO_COLORS: LabPalette = {
  id: 'two',
  label: '2 colours',
  colors: ['#f7f1e5', '#23395b'],
};

export const TWO_COLORS_DARK: LabPalette = {
  id: 'two-dark',
  label: '2 colours, dark',
  colors: ['#161a26', '#f0bb58'],
};

export const SHEET_PALETTES = [LIGHT, DARK, TWO_COLORS] as const;
