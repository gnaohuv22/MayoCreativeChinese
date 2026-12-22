import { Injectable, computed, signal } from '@angular/core';
import { RequestCache } from '../../../services/request-cache';
import { getSupabase, sessionError, writeErrorMessage } from '../../../services/supabase.client';
import { setVocabCollections } from '../../flashcards/models/vocab-card.model';
import {
  DEFAULT_EXAM_COLLECTIONS,
  type CollectionKind,
  type ExamCollection,
  type VocabCollectionRow,
} from '../models/collection.model';

const EXAM_FIELDS = 'key, title, short_label, badge, color, subtitle, hsk_version, levels, is_visible';
const VOCAB_FIELDS = `${EXAM_FIELDS}, description, highlight, level_prefix, merge_advanced, cumulative, grouping`;

/** Bộ sưu tập hiếm khi đổi; trang quản lý tải lại sau mỗi lần ghi */
const CACHE_TTL_MS = 30 * 60 * 1000;

/** Bộ từ vựng & bộ đề thi (migration 041). Người học chỉ nhận các bộ đang hiện (RLS). */
@Injectable({ providedIn: 'root' })
export class CollectionService {
  private readonly supabase = getSupabase();
  private readonly cache = new RequestCache(CACHE_TTL_MS);

  /** Mọi bộ đề đọc được, theo thứ tự hiển thị */
  readonly examCollections = signal<ExamCollection[]>(DEFAULT_EXAM_COLLECTIONS);
  /** Bộ đề hiện ở trang học viên */
  readonly visibleExamCollections = computed(() => this.examCollections().filter(c => c.is_visible));

  /** Nạp bộ từ vựng vào `vocabCollections()`; lỗi → giữ danh sách đang có */
  async loadVocab(): Promise<{ rows?: VocabCollectionRow[]; error?: string }> {
    const res = await this.fetch<VocabCollectionRow>('vocab_collections', VOCAB_FIELDS);
    if (res.rows) setVocabCollections(res.rows);
    return res;
  }

  /** Nạp bộ đề vào `examCollections`; lỗi → giữ danh sách đang có */
  async loadExams(): Promise<{ rows?: ExamCollection[]; error?: string }> {
    const res = await this.fetch<ExamCollection>('exam_collections', EXAM_FIELDS);
    if (res.rows) this.examCollections.set(res.rows);
    return res;
  }

  private fetch<T>(table: string, columns: string): Promise<{ rows?: T[]; error?: string }> {
    return this.cache.get(table, async () => {
      const { data, error } = await this.supabase.from(table).select(columns).order('sort_order').order('key');
      if (error) {
        console.error('Collections query failed:', error);
        return { error: error.message };
      }
      return { rows: (data ?? []) as unknown as T[] };
    }, r => !r.error);
  }

  /** Số từ / số đề đang có trong từng bộ (mọi trạng thái) */
  async countItems(kind: CollectionKind): Promise<Map<string, number> | null> {
    const counts = new Map<string, number>();
    if (kind === 'vocab') {
      const { data, error } = await this.supabase.rpc('vocab_level_counts');
      if (error) return null;
      for (const r of (data ?? []) as { collection: string; cards: number }[]) {
        counts.set(r.collection, (counts.get(r.collection) ?? 0) + Number(r.cards));
      }
      return counts;
    }
    const { data, error } = await this.supabase.from('exams').select('collection');
    if (error) return null;
    for (const r of data ?? []) counts.set(r.collection, (counts.get(r.collection) ?? 0) + 1);
    return counts;
  }

  save(kind: CollectionKind, data: ExamCollection | VocabCollectionRow, create: boolean): Promise<{ error?: string }> {
    return this.write('save_collection', { p_kind: kind, p_data: data, p_create: create });
  }

  remove(kind: CollectionKind, key: string): Promise<{ error?: string }> {
    return this.write('delete_collection', { p_kind: kind, p_key: key });
  }

  reorder(kind: CollectionKind, keys: string[]): Promise<{ error?: string }> {
    return this.write('reorder_collections', { p_kind: kind, p_keys: keys });
  }

  /** `ids`: mọi đề của một bộ + cấp theo thứ tự mới */
  reorderExams(ids: string[]): Promise<{ error?: string }> {
    return this.write('reorder_exams', { p_ids: ids });
  }

  private async write(fn: string, args: Record<string, unknown>): Promise<{ error?: string }> {
    const expired = await sessionError();
    if (expired) return { error: expired };
    const { error } = await this.supabase.rpc(fn, args);
    // Bộ, đề và từ của người học phụ thuộc lẫn nhau (ẩn bộ → mất đề) nên xoá mọi cache đọc
    RequestCache.clearAll();
    return error ? { error: writeErrorMessage(error) } : {};
  }
}
