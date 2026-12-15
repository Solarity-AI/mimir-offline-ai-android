import {useTheme} from '../../hooks/useTheme';

const dark = {
  canvas: '#09182C',
  surface: '#112944',
  raised: '#1B3956',
  border: '#31577C',
  text: '#F0F7FF',
  muted: '#B2CBE2',
  accent: '#55DBEE',
  onAccent: '#071C30',
};

const light: typeof dark = {
  canvas: '#BCD8EF',
  surface: '#D4E9F9',
  raised: '#A6C9E4',
  border: '#6E9CBE',
  text: '#09182C',
  muted: '#284966',
  accent: '#005B73',
  onAccent: '#F0F7FF',
};

export function useSimpleColors() {
  return useTheme().dark ? dark : light;
}
