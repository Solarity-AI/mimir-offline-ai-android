/**
 * Text as a search compares it: "istanbul" finds "İSTANBUL", "resume" finds
 * "Résumé". `toLocaleLowerCase` can't: in English it makes 2 characters of İ,
 * and in Turkish it makes ı of I.
 */
export const foldText = (text: string): string =>
  text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/ı/g, 'i');
