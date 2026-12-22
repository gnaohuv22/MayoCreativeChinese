import { signal } from '@angular/core';
import type { VocabCollectionRow } from '../../collections/models/collection.model';

/** Phiên bản chuẩn HSK */
export type HskVersion = '2.0' | '3.0';

/** Khoá của bộ từ vựng (public.vocab_collections.key) — mỗi từ thuộc đúng 1 bộ */
export type VocabCollection = string;

/** Cách chia nhỏ từ vựng trong 1 cấp */
export type VocabGrouping = 'lesson' | 'topic' | null;

export interface VocabCollectionConfig {
  key: VocabCollection;
  /** Tên đầy đủ, VD "Từ Vựng HSK 2.0" */
  title: string;
  /** Nhãn ngắn cho breadcrumb / select, VD "HSK 2.0" */
  shortLabel: string;
  /** Các cấp lưu trong DB (bộ HSK 1-9 lưu 7, 8, 9 riêng dù hiển thị gộp) */
  levels: number[];
  /** Các tham số `:level` hợp lệ ('7-9' = gộp cao cấp) */
  levelParams: string[];
  /** Tiền tố tên cấp, VD "NEW HSK" */
  levelPrefix: string;
  version: HskVersion;
  grouping: VocabGrouping;
  /** Cấp sau chứa trọn từ của cấp trước (HSK 2.0: 150 → 300 → … → 5000) — tổng cả bộ = cấp cao nhất */
  cumulative: boolean;
  badge: string;
  color: VocabCollectionRow['color'];
  subtitle: string;
  description: string;
  highlight: string;
  visible: boolean;
}

/** Cấp cao cấp gộp trong bộ "Từ vựng HSK 1 - 9" (không tách 7, 8, 9) */
export const ADVANCED_LEVEL_PARAM = '7-9';
export const ADVANCED_LEVELS = [7, 8, 9];

export function toVocabCollectionConfig(row: VocabCollectionRow): VocabCollectionConfig {
  const levels = [...row.levels].sort((a, b) => a - b);
  return {
    key: row.key,
    title: row.title,
    shortLabel: row.short_label,
    levels,
    levelParams: row.merge_advanced
      ? [...levels.filter(l => l < ADVANCED_LEVELS[0]).map(String), ADVANCED_LEVEL_PARAM]
      : levels.map(String),
    levelPrefix: row.level_prefix,
    version: row.hsk_version,
    grouping: row.grouping,
    cumulative: row.cumulative,
    badge: row.badge,
    color: row.color,
    subtitle: row.subtitle,
    description: row.description,
    highlight: row.highlight,
    visible: row.is_visible,
  };
}

/** Dùng khi chưa tải được danh sách bộ — trùng dữ liệu khởi tạo của migration 041 */
export const DEFAULT_VOCAB_COLLECTIONS: VocabCollectionRow[] = [
  {
    key: 'hsk2', title: 'Từ Vựng HSK 2.0', short_label: 'HSK 2.0', badge: 'HSK 2.0', color: 'blue',
    subtitle: 'Theo tiêu chuẩn đánh giá năng lực 6 cấp cũ (HSK 1 - HSK 6)',
    description: 'Hệ thống từ vựng 6 cấp độ (HSK 1 đến HSK 6) theo tiêu chuẩn đánh giá năng lực 6 cấp cũ. Phù hợp cho ôn luyện thi HSK format cũ.',
    highlight: '', hsk_version: '2.0', level_prefix: 'HSK', levels: [1, 2, 3, 4, 5, 6],
    merge_advanced: false, cumulative: true, grouping: null, is_visible: true,
  },
  {
    key: 'hsk3', title: 'Từ Vựng HSK 3.0', short_label: 'HSK 3.0', badge: 'NEW HSK', color: 'purple',
    subtitle: 'Chuẩn 9 cấp độ theo bài học của giáo trình NEW HSK 3.0',
    description: 'Chuẩn 9 cấp độ mới phân chia theo bài học của giáo trình NEW HSK 3.0, giúp tiếp thu từ vựng theo ngữ cảnh thực tế.',
    highlight: 'Chia theo bài học & giáo trình', hsk_version: '3.0', level_prefix: 'NEW HSK', levels: [1, 2, 3, 4, 5, 6, 7, 8, 9],
    merge_advanced: false, cumulative: false, grouping: 'lesson', is_visible: true,
  },
  {
    key: 'combined', title: 'Từ Vựng HSK 1 - 9', short_label: 'HSK 1-9', badge: 'Toàn diện', color: 'pink',
    subtitle: 'Từ sơ cấp 1 đến cao cấp 9 theo Tiêu chuẩn phân cấp trình độ giáo dục Trung văn quốc tế',
    description: 'Kho từ vựng HSK tổng hợp đầy đủ từ cấp độ sơ cấp 1 đến cao cấp 9 theo Tiêu chuẩn phân cấp trình độ giáo dục Trung văn quốc tế.',
    highlight: '', hsk_version: '3.0', level_prefix: 'HSK', levels: [1, 2, 3, 4, 5, 6, 7, 8, 9],
    merge_advanced: true, cumulative: false, grouping: null, is_visible: true,
  },
  {
    key: 'supplement', title: 'Từ Vựng Bổ Sung HSK 2.0 → 3.0', short_label: 'Bổ sung 2.0 → 3.0', badge: 'Nâng cấp', color: 'amber',
    subtitle: 'Từ vựng cần học thêm khi chuyển từ HSK 2.0 lên HSK 3.0, chia theo chủ đề',
    description: 'Tập hợp từ vựng mới cần học thêm khi nâng cấp từ chuẩn HSK 2.0 lên chuẩn HSK 3.0 cho các cấp độ 3 đến 6, chia theo chủ đề.',
    highlight: 'Chia theo chủ đề • HSK 3, 4, 5, 6', hsk_version: '3.0', level_prefix: 'HSK', levels: [3, 4, 5, 6],
    merge_advanced: false, cumulative: false, grouping: 'topic', is_visible: true,
  },
];

/** Danh sách bộ đang dùng, theo thứ tự hiển thị — CollectionService nạp từ DB */
const registry = signal<VocabCollectionConfig[]>(DEFAULT_VOCAB_COLLECTIONS.map(toVocabCollectionConfig));
export const vocabCollections = registry.asReadonly();

export function setVocabCollections(rows: VocabCollectionRow[]): void {
  registry.set(rows.map(toVocabCollectionConfig));
}

export function findVocabCollection(key: string | null | undefined): VocabCollectionConfig | undefined {
  return registry().find(c => c.key === key);
}

/** Cấu hình của 1 bộ; bộ không còn / không được xem → cấu hình trống để trang không lỗi */
export function vocabCollection(key: VocabCollection): VocabCollectionConfig {
  return findVocabCollection(key) ?? {
    key, title: key, shortLabel: key, levels: [], levelParams: [], levelPrefix: 'HSK', version: '3.0', grouping: null,
    cumulative: false, badge: '', color: 'blue', subtitle: '', description: '', highlight: '', visible: false,
  };
}

/** Các cấp có thể lưu cho 1 bộ */
export function collectionLevels(collection: VocabCollection): number[] {
  return vocabCollection(collection).levels;
}

/** Từ vựng — stored in Supabase PostgreSQL */
export interface VocabCard {
  id?: number;
  collection?: VocabCollection;
  hanzi: string;
  pinyin: string;
  meaning: string;
  hsk_level: number;
  hsk_version?: HskVersion;
  lesson_number?: number | null;
  lesson_title?: string | null;
  /** Chủ đề (bộ chia theo chủ đề) */
  topic?: string | null;
  /** Nhiều ví dụ ngăn cách bằng xuống dòng — dòng thứ N của 3 cột ví dụ là 1 ví dụ */
  example?: string | null;
  example_pinyin?: string | null;
  example_meaning?: string | null;
  created_at?: string;
  updated_at?: string;
}

/** Row shape returned from Supabase (snake_case matches DB columns) */
export type VocabCardRow = VocabCard;

/** Phạm vi từ vựng đang học: 1 bộ + cấp (+ bài / chủ đề) */
export interface VocabScope {
  collection: VocabCollection;
  /** Tham số route `:level` ('1'…'9' hoặc '7-9') */
  levelParam: string;
  /** Số bài (bộ chia theo bài học). 0 = chưa phân bài */
  lesson?: number | null;
  /** Tên chủ đề (bộ chia theo chủ đề). '' = chưa phân chủ đề */
  topic?: string | null;
}

/** Tiến độ user cho một thẻ — stored in IndexedDB */
export interface CardProgress {
  id?: number;
  /** vocab_cards.id — phân biệt các từ cùng Hán tự nhưng khác nghĩa (bản ghi cũ có thể chưa có) */
  cardId?: number;
  hanzi: string;
  hskLevel: number;
  hskVersion?: HskVersion;
  confidence: 0 | 1 | 2 | 3;
  reviewCount: number;
  lastReviewed?: number;
  bookmarked: boolean;
}

/** Merged view: vocab data + user progress */
export interface StudyCard {
  vocab: VocabCard;
  progress: CardProgress | null;
  flipped: boolean;
}

/** Parsed row from CSV/XLSX import (bộ từ vựng chọn trên giao diện, không lấy từ file) */
export interface ParsedImportRow {
  hanzi: string;
  pinyin: string;
  meaning: string;
  hsk_level: number;
  lesson_number?: number;
  lesson_title?: string;
  topic?: string;
  example?: string;
  example_pinyin?: string;
  example_meaning?: string;
}

/** Một nghĩa đã có trong DB của cùng Hán tự */
export interface ExistingMeaning {
  pinyin: string;
  meaning: string;
}

/** Validated import row with status */
export interface ValidatedImportRow {
  row: ParsedImportRow;
  rowIndex: number;
  status: 'valid' | 'duplicate' | 'error';
  errors: string[];
  selected: boolean;
  /**
   * Các nghĩa đã có trong DB của cùng Hán tự (cùng bộ, cùng cấp) nhưng khác pinyin/nghĩa.
   * Vẫn được thêm, nhưng phải xác nhận trước.
   */
  sameHanziMatches?: ExistingMeaning[];
}

/** Stats for a single HSK level */
export interface LevelStats {
  totalCards: number;
  reviewed: number;
  mastered: number;
  bookmarked: number;
}

/** Một nhóm từ trong 1 cấp: bài học hoặc chủ đề */
export interface VocabGroupInfo {
  /** Tham số route: số bài ('0' = chưa phân bài) hoặc tên chủ đề ('' = chưa phân chủ đề) */
  key: string;
  /** Số bài (chỉ với bài học) */
  lessonNumber?: number;
  title: string;
  wordCount: number;
}

/** Chuyển tham số route `:level` thành danh sách cấp ('7-9' → [7, 8, 9], '3' → [3]) */
export function parseLevelParam(param: string | null | undefined): number[] {
  if (param === ADVANCED_LEVEL_PARAM) return ADVANCED_LEVELS;
  const n = Number(param);
  return Number.isInteger(n) && n >= 1 && n <= 9 ? [n] : [1];
}

/** Chuẩn hoá text để so trùng: NFC, gộp khoảng trắng, bỏ khoảng trắng đầu/cuối */
function normalizeText(value: string | null | undefined): string {
  return (value ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();
}

type KeyCard = { collection?: VocabCollection | null; hanzi: string; hsk_level: number };

/**
 * Key xác định 1 mục từ duy nhất: chỉ coi là trùng khi Hán tự + pinyin + nghĩa (cùng bộ, cùng cấp) đều giống.
 * Pinyin & nghĩa so không phân biệt hoa/thường.
 */
export function vocabEntryKey(card: KeyCard & { pinyin: string; meaning: string }): string {
  return [
    card.collection || 'hsk2',
    card.hsk_level,
    normalizeText(card.hanzi),
    normalizeText(card.pinyin).toLowerCase(),
    normalizeText(card.meaning).toLowerCase(),
  ].join('|');
}

/**
 * Key "bộ + Hán tự + pinyin" — nhận ra cùng 1 từ ở các cấp của bộ tích luỹ (HSK 2.0),
 * nơi nghĩa ghi ở mỗi cấp hơi khác nhau. Pinyin giữ dấu thanh để tách 得 de / dé / děi.
 */
export function vocabWordKey(card: { collection?: VocabCollection | null; hanzi: string; pinyin: string }): string {
  return [
    card.collection || 'hsk2',
    normalizeText(card.hanzi),
    normalizeText(card.pinyin).toLowerCase().replace(/\s+/g, ''),
  ].join('|');
}

/** Key "bộ + cấp + Hán tự" — dùng để hỏi xác nhận khi cùng chữ nhưng khác nghĩa */
export function vocabHanziKey(card: KeyCard): string {
  return [card.collection || 'hsk2', card.hsk_level, normalizeText(card.hanzi)].join('|');
}

/** Một ví dụ đã tách dòng (hội thoại A/B giữ nhiều dòng trong 1 ví dụ) */
export interface VocabExample {
  text: string;
  pinyin: string;
  meaning: string;
  /** Câu tiếng Trung để đọc to (bỏ nhãn người nói "A:", "B:") */
  speakText: string;
}

/** Nhãn người nói trong hội thoại: "A:", "B：", "甲:", "乙:" */
const SPEAKER_LABEL = /^\s*[A-Z甲乙]\s*[:：]\s*/;
/** Số thứ tự ví dụ do người nhập tự gõ: "VD1:", "VD 2.", "1/", "2)" — giao diện đã tự đánh số */
const EXAMPLE_NUMBER = /^\s*(?:VD\s*\d+\s*[:.)/]?|\d+\s*[/.)])\s*/i;

function lines(value: string | null | undefined): string[] {
  return (value ?? '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
}

/**
 * Tách các ví dụ theo xuống dòng: dòng thứ N của câu ví dụ / pinyin / nghĩa là 1 ví dụ.
 * - Nếu mọi dòng của câu ví dụ là lượt thoại ("A: …", "B: …") thì cả đoạn là 1 ví dụ hội thoại.
 * - Số thứ tự tự gõ ("VD1:", "1/") được bỏ vì giao diện tự đánh số.
 * - Số dòng giữa các cột lệch nhau thì các dòng thừa vẫn được giữ.
 */
export function splitExamples(card: Pick<VocabCard, 'example' | 'example_pinyin' | 'example_meaning'>): VocabExample[] {
  const texts = lines(card.example);
  const pinyins = lines(card.example_pinyin);
  const meanings = lines(card.example_meaning);

  if (texts.length > 1 && texts.every(t => SPEAKER_LABEL.test(t))) {
    return [{
      text: texts.join('\n'),
      pinyin: pinyins.join('\n'),
      meaning: meanings.join('\n'),
      speakText: texts.map(t => t.replace(SPEAKER_LABEL, '')).join('\n'),
    }];
  }

  const strip = (v: string | undefined) => (v ?? '').replace(EXAMPLE_NUMBER, '');
  const count = Math.max(texts.length, pinyins.length, meanings.length);
  const result: VocabExample[] = [];
  for (let i = 0; i < count; i++) {
    const text = strip(texts[i]);
    const ex = { text, pinyin: strip(pinyins[i]), meaning: strip(meanings[i]), speakText: text };
    if (ex.text || ex.pinyin || ex.meaning) result.push(ex);
  }
  return result;
}
