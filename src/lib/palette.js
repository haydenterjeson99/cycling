/**
 * The theme, for the parts of the app that draw rather than style.
 *
 * Canvas charts and Leaflet layers cannot read CSS custom properties, so these
 * values have to exist in JavaScript too. They exist ONLY here — tokens.css is
 * the other half of the same palette and the two must be changed together.
 *
 * The split between a hue and its `-ink` step is not cosmetic. The four accent
 * hues are fills: every one of them carries an ink label on top and clears
 * 4.70:1 that way. As text on the ivory canvas they do not — #fbbc05 sits at
 * 1.62:1, legible as a band and invisible as a word — so anything that renders
 * as type uses the darkened step instead.
 */

export const palette = {
  bg: '#faf9f5',
  surface: '#ffffff',
  surface2: '#f0eee6',
  line: '#d1cfc5',
  lineStrong: '#b0aea5',

  text: '#141413',
  quiet: '#5e5d59',
  faint: '#87867f',

  // Fills.
  easy: '#34a853',
  tempo: '#fbbc05',
  hard: '#ea4335',
  accent: '#4285f4',
  ink: '#000000',
  transit: '#8f8b80',

  // The same hues, stepped down until they are legal as text on ivory.
  easyInk: '#1e7e34',
  tempoInk: '#8a6100',
  hardInk: '#c5221f',
  accentInk: '#1a66d0',

  // Strava orange, used for exactly one thing: the button that connects Strava.
  strava: '#fc4c02',
};

/** rgb triples, for the interpolations that have to happen numerically. */
export const rgb = {
  easy: [52, 168, 83],
  hard: [234, 67, 53],
  transit: [143, 139, 128],
  accent: [66, 133, 244],
};

/** Ink at an opacity, for grid lines and terrain fills over the ivory canvas. */
export function inkAlpha(a) {
  return `rgba(20, 20, 19, ${a})`;
}
