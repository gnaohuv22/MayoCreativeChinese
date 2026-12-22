import { describe, expect, it } from 'vitest';
import { collectionKey } from './collection.model';

describe('collectionKey', () => {
  it('bỏ dấu tiếng Việt và ký tự lạ', () => {
    expect(collectionKey('Đề thật 2026', [])).toBe('de-that-2026');
    expect(collectionKey('Bổ sung 2.0 → 3.0', [])).toBe('bo-sung-2-0-3-0');
  });

  it('không quá 20 ký tự, không kết thúc bằng gạch nối', () => {
    const key = collectionKey('Từ vựng giao tiếp văn phòng', ['tu-vung-giao-tie']);
    expect(key.length).toBeLessThanOrEqual(20);
    expect(key).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
  });

  it('tránh trùng bộ có sẵn và đường dẫn dành riêng', () => {
    expect(collectionKey('HSK2', ['hsk2'])).toBe('hsk2-2');
    expect(collectionKey('HSK', [])).toBe('hsk-2');
    expect(collectionKey('汉语', ['bo'])).toBe('bo-2');
  });
});
