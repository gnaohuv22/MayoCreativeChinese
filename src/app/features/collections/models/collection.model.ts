import type { HskVersion } from '../../exams/models/exam.model';

export type CollectionKind = 'vocab' | 'exam';

export type CollectionColor = 'blue' | 'purple' | 'pink' | 'amber' | 'emerald' | 'sky';

/** Màu nhãn của bộ — khớp ràng buộc `color` (migration 041) */
export const COLLECTION_COLORS: Record<CollectionColor, { label: string; badge: string }> = {
  blue: { label: 'Xanh dương', badge: 'bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/20' },
  purple: { label: 'Tím', badge: 'bg-purple-500/10 text-purple-600 dark:text-purple-400 border-purple-500/20' },
  pink: { label: 'Hồng', badge: 'bg-brand-pink/10 text-brand-pink border-brand-pink/20' },
  amber: { label: 'Vàng', badge: 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20' },
  emerald: { label: 'Xanh lá', badge: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20' },
  sky: { label: 'Xanh da trời', badge: 'bg-sky-500/10 text-sky-600 dark:text-sky-400 border-sky-500/20' },
};

/** Bộ đề thi (public.exam_collections) */
export interface ExamCollection {
  key: string;
  title: string;
  short_label: string;
  badge: string;
  color: CollectionColor;
  subtitle: string;
  hsk_version: HskVersion;
  levels: number[];
  is_visible: boolean;
}

/** Bộ từ vựng (public.vocab_collections) */
export interface VocabCollectionRow extends ExamCollection {
  description: string;
  highlight: string;
  level_prefix: string;
  /** Gộp cấp 7, 8, 9 thành "7-9" */
  merge_advanced: boolean;
  /** Cấp sau chứa trọn từ của cấp trước — tổng cả bộ = cấp cao nhất */
  cumulative: boolean;
  grouping: 'lesson' | 'topic' | null;
}

/** Dùng khi chưa tải được danh sách bộ — trùng dữ liệu khởi tạo của migration 041 */
export const DEFAULT_EXAM_COLLECTIONS: ExamCollection[] = [
  {
    key: 'hsk2', title: 'Thi Thử HSK 2.0', short_label: 'HSK 2.0', badge: 'Tiêu chuẩn', color: 'blue',
    subtitle: 'Hệ thống 6 cấp độ truyền thống: HSK 1 → HSK 6', hsk_version: '2.0', levels: [1, 2, 3, 4, 5, 6], is_visible: true,
  },
  {
    key: 'hsk3', title: 'Thi Thử HSK 3.0', short_label: 'HSK 3.0', badge: 'Mới nhất', color: 'purple',
    subtitle: 'Chuẩn 9 cấp độ mới: NEW HSK 1 → NEW HSK 9', hsk_version: '3.0', levels: [1, 2, 3, 4, 5, 6, 7, 8, 9], is_visible: true,
  },
];

/** Các cấp có trong một chuẩn HSK */
export function versionLevels(version: HskVersion): number[] {
  return version === '2.0' ? [1, 2, 3, 4, 5, 6] : [1, 2, 3, 4, 5, 6, 7, 8, 9];
}

/** Tên ngắn → khoá của bộ (dùng trong đường dẫn), không trùng `taken`. VD "Đề thật" → "de-that" */
export function collectionKey(label: string, taken: string[]): string {
  const base = label
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 16)
    .replace(/^-+|-+$/g, '') || 'bo';
  // 'manage', 'hsk' là đường dẫn có sẵn trong /flashcards
  const used = new Set([...taken, 'manage', 'hsk']);
  if (!used.has(base)) return base;
  let n = 2;
  while (used.has(`${base}-${n}`)) n++;
  return `${base}-${n}`;
}
