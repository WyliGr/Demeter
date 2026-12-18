export const CALENDAR_COLORS = [
  '#2f8f5f',
  '#d05a34',
  '#b57d0e',
  '#1f7f94',
  '#7357c5',
  '#b5457a',
  '#5b8f22',
  '#2f66cc',
];

export const AVATAR_COLORS = [
  '#2f8f5f',
  '#d05a34',
  '#1f7f94',
  '#7357c5',
  '#b5457a',
  '#2f66cc',
  '#5b8f22',
  '#b57d0e',
];

export function accountColor(id: number): string {
  return AVATAR_COLORS[Math.abs(id) % AVATAR_COLORS.length];
}
