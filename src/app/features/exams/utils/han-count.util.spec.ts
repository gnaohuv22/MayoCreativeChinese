import { describe, expect, it } from 'vitest';
import { countHanCharacters } from './han-count.util';

describe('countHanCharacters', () => {
  it('counts Chinese characters only', () => {
    expect(countHanCharacters('我家有四口人：爸爸、妈妈。')).toBe(10);
    expect(countHanCharacters('我 HSK 3，\n你好！')).toBe(3);
  });

  it('returns 0 for empty answers', () => {
    expect(countHanCharacters('')).toBe(0);
    expect(countHanCharacters(undefined)).toBe(0);
  });
});
