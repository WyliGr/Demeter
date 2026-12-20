export const CALENDAR_COLORS = [
  '#2a7d4f',
  '#bc512f',
  '#96670c',
  '#1e7a8e',
  '#7357c5',
  '#b5457a',
  '#4f7a1e',
  '#2f66cc',
];

export const AVATAR_COLORS = [
  '#2a7d4f',
  '#bc512f',
  '#1e7a8e',
  '#7357c5',
  '#b5457a',
  '#2f66cc',
  '#4f7a1e',
  '#96670c',
];

export function accountColor(id: number): string {
  return AVATAR_COLORS[Math.abs(id) % AVATAR_COLORS.length];
}
