import { HSK_WORDS } from './hsk-word-list.mjs';

// version → Map(từ → cấp)
const LEVELS = Object.fromEntries(Object.entries(HSK_WORDS).map(([version, levels]) =>
  [version, new Map(levels.flatMap((words, index) => words.split(' ').map(word => [word, index + 1])))]));
const MAX_WORD = 4; // từ dài nhất trong danh sách

/** Nhóm các từ trong bài viết theo cấp HSK để model không phải tự đoán cấp của từ. null nếu không rõ phiên bản HSK. */
export function wordsByHskLevel(text, version) {
  const levels = LEVELS[version];
  if (!levels) return null;
  const groups = {};
  const add = (word, level) => {
    const key = !level ? 'not_listed' : level === 7 ? 'HSK 7-9' : `HSK ${level}`;
    (groups[key] ??= new Set()).add(word);
  };
  for (const [run] of text.matchAll(/\p{Script=Han}+/gu)) {
    const chars = [...run];
    let unknown = '';
    for (let i = 0; i < chars.length;) {
      let size = Math.min(MAX_WORD, chars.length - i);
      while (size > 0 && !levels.has(chars.slice(i, i + size).join(''))) size--;
      if (!size) {
        unknown += chars[i++];
        continue;
      }
      if (unknown) add(unknown);
      unknown = '';
      const word = chars.slice(i, i + size).join('');
      add(word, levels.get(word));
      i += size;
    }
    if (unknown) add(unknown);
  }
  return Object.fromEntries(Object.entries(groups).sort().map(([key, words]) => [key, [...words]]));
}
