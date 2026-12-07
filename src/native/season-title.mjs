const ORDINAL_DIGITS = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };

function ordinalNumber(value) {
  if (/^\d+$/.test(value)) return Number(value);
  if (!/[十百]/.test(value)) return Number([...value].map(char => ORDINAL_DIGITS[char]).join(''));
  let total = 0, digit = 0;
  for (const char of value) {
    if (char === '十' || char === '百') {
      total += (digit || 1) * (char === '十' ? 10 : 100);
      digit = 0;
    } else {
      digit = ORDINAL_DIGITS[char];
    }
  }
  return total + digit;
}

export function seasonTitle(title) {
  const text = String(title || '').normalize('NFKC').replace(/\s+/g, '').toLowerCase();
  const match = text.match(/^(.*?)(?:(?:第)?([一二三四五六七八九十百零〇两兩\d]+)[季部]|[（(](?:第)?([一二三四五六七八九十百零〇两兩\d]+)(?:[季部])?[）)]|season(\d+))$/i);
  if (!match) return { base: text, season: 1, explicit: false };
  const season = ordinalNumber(match[2] || match[3] || match[4]);
  // Bare bracket numbers can be years or other title metadata; accept only modest season numbers.
  if (match[3] && season > 99) return { base: text, season: 1, explicit: false };
  if (!Number.isSafeInteger(season) || season < 1) return { base: text, season: 1, explicit: false, invalid: true };
  return { base: match[1], season, explicit: true };
}

export function normalizeDownloadNumbers(name) {
  const text = String(name || '').replace(/[０-９]/g, digit => digit.normalize('NFKC'));
  const replaceNumber = (ordinal) => {
    const value = ordinalNumber(ordinal);
    return Number.isSafeInteger(value) && value > 0 ? String(value) : ordinal;
  };
  return text
    .replace(/(第\s*)([一二三四五六七八九十百零〇两兩]+)(?=\s*[季部集话話回])/g, (_, prefix, ordinal) => prefix + replaceNumber(ordinal))
    .replace(/([一二三四五六七八九十百零〇两兩]+)(?=\s*季\s*$)/, replaceNumber);
}
