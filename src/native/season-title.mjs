const ORDINAL_DIGITS = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const UPPERCASE_ORDINALS = {
  壹: '一', 贰: '二', 貳: '二', 叁: '三', 參: '三', 叄: '三', 肆: '四',
  伍: '五', 陆: '六', 陸: '六', 柒: '七', 捌: '八', 玖: '九', 拾: '十', 佰: '百',
};
const SEASON_NUMBER_CHARS = `${Object.keys(ORDINAL_DIGITS).join('')}十百${Object.keys(UPPERCASE_ORDINALS).join('')}`;
const DISPLAY_ORDINAL = `[${SEASON_NUMBER_CHARS}\\d０-９](?:\\s*[${SEASON_NUMBER_CHARS}\\d０-９])*`;
const SEASON_SUFFIX = new RegExp(
  `^(.*?)(?:(?:第\\s*)?(${DISPLAY_ORDINAL})\\s*[季部]|[（(]\\s*(?:第\\s*)?(${DISPLAY_ORDINAL})\\s*(?:[季部]\\s*)?[）)]|season\\s*([\\d０-９]+))$`,
  'di',
);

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
  const match = text.match(SEASON_SUFFIX);
  if (!match) return { base: text, season: 1, explicit: false };
  const ordinal = match[2] || match[3] || match[4];
  const season = ordinalNumber([...ordinal].map(char => UPPERCASE_ORDINALS[char] || char).join(''));
  // Bare bracket numbers can be years or other title metadata; accept only modest season numbers.
  if (match[3] && season > 99) return { base: text, season: 1, explicit: false };
  if (!Number.isSafeInteger(season) || season < 1) return { base: text, season: 1, explicit: false, invalid: true };
  return { base: match[1], season, explicit: true };
}

export function titleWithoutSeason(title) {
  const text = String(title || '').trim();
  if (!seasonTitle(text).explicit) return text;
  return text.match(SEASON_SUFFIX)?.[1].replace(/[\s:：–—-]+$/, '') || text;
}

export function normalizeSeasonNumber(title) {
  const text = String(title || '').trim();
  const { season, explicit } = seasonTitle(text);
  if (!explicit) return text;
  const indices = text.match(SEASON_SUFFIX)?.indices;
  const ordinal = indices?.[2] || indices?.[3] || indices?.[4];
  if (!ordinal) return text;
  return text.slice(0, ordinal[0]) + season + text.slice(ordinal[1]);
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
