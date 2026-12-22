import { Component, ChangeDetectionStrategy, ElementRef, computed, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AppIconComponent } from '../../../../components/shared/icon/app-icon';
import { AuthService } from '../../../../services/auth.service';
import { ToastService } from '../../../../services/toast.service';
import { ExamService } from '../../../exams/services/exam.service';
import type { Exam, HskVersion } from '../../../exams/models/exam.model';
import { CollectionService } from '../../services/collection.service';
import {
  COLLECTION_COLORS,
  collectionKey,
  versionLevels,
  type CollectionColor,
  type CollectionKind,
  type ExamCollection,
  type VocabCollectionRow,
} from '../../models/collection.model';

/** Bộ đề không có các cột riêng của từ vựng → để giá trị mặc định */
type Row = VocabCollectionRow;

const EMPTY_ROW: Row = {
  key: '', title: '', short_label: '', badge: '', color: 'blue', subtitle: '', hsk_version: '3.0', levels: [], is_visible: false,
  description: '', highlight: '', level_prefix: 'HSK', merge_advanced: false, cumulative: false, grouping: null,
};

const ADVANCED = [7, 8, 9];

/** Quản lý bộ từ vựng & bộ đề: thêm, sửa, ẩn/hiện, xoá, đổi thứ tự; sắp thứ tự đề trong bộ */
@Component({
  selector: 'app-admin-collections',
  standalone: true,
  imports: [FormsModule, AppIconComponent],
  templateUrl: './admin-collections.html',
  styleUrl: './admin-collections.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AdminCollectionsComponent {
  private readonly collectionService = inject(CollectionService);
  private readonly examService = inject(ExamService);
  private readonly toast = inject(ToastService);
  private readonly auth = inject(AuthService);
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('formDialog');

  protected readonly canCreate = computed(() => this.auth.can('content.create'));
  protected readonly canUpdate = computed(() => this.auth.can('content.update'));
  protected readonly canDelete = computed(() => this.auth.can('content.delete'));
  protected readonly colors = COLLECTION_COLORS;
  protected readonly colorOptions = Object.entries(COLLECTION_COLORS) as [CollectionColor, { label: string; badge: string }][];
  protected readonly tabs: { kind: CollectionKind; label: string }[] = [
    { kind: 'vocab', label: 'Từ vựng' },
    { kind: 'exam', label: 'Đề thi' },
  ];

  readonly kind = signal<CollectionKind>('vocab');
  readonly rows = signal<Row[]>([]);
  /** null = không đếm được: coi như bộ có nội dung */
  readonly counts = signal<Map<string, number> | null>(null);
  readonly loading = signal(true);
  readonly loadError = signal<string | null>(null);
  /** Đang ghi (đổi thứ tự, ẩn/hiện, xoá, lưu) — khoá các nút để không ghi chồng */
  readonly busy = signal(false);

  readonly form = signal<Row | null>(null);
  readonly creating = signal(false);
  readonly formError = signal<string | null>(null);
  /** Bộ đang sửa đã có nội dung → không đổi được chuẩn HSK và cách chia nhóm */
  readonly locked = computed(() => !this.creating() && this.countOf(this.form()?.key ?? '') !== 0);
  readonly levelOptions = computed(() => versionLevels(this.form()?.hsk_version ?? '3.0'));
  readonly canMerge = computed(() => ADVANCED.every(l => this.form()?.levels.includes(l)));

  /** Bộ đề đang mở để sắp thứ tự */
  readonly openKey = signal<string | null>(null);
  readonly exams = signal<Exam[]>([]);
  readonly examsLoading = signal(false);
  readonly examGroups = computed(() => {
    const groups = new Map<number, Exam[]>();
    for (const e of this.exams()) groups.set(e.hsk_level, [...(groups.get(e.hsk_level) ?? []), e]);
    return [...groups].sort(([a], [b]) => a - b).map(([level, items]) => ({ level, items }));
  });

  constructor() {
    void this.load();
  }

  async setKind(kind: CollectionKind) {
    if (this.kind() === kind || this.busy()) return;
    this.kind.set(kind);
    this.openKey.set(null);
    this.rows.set([]);
    this.loading.set(true);
    await this.load();
  }

  async load() {
    const kind = this.kind();
    this.loadError.set(null);
    const [res, counts] = await Promise.all([
      kind === 'vocab' ? this.collectionService.loadVocab() : this.collectionService.loadExams(),
      this.collectionService.countItems(kind),
    ]);
    // Người dùng đã chuyển tab trong lúc tải
    if (this.kind() !== kind) return;
    this.loading.set(false);
    if (res.error) {
      this.loadError.set(res.error);
      return;
    }
    this.rows.set((res.rows ?? []).map(r => ({ ...EMPTY_ROW, ...r })));
    this.counts.set(counts);
  }

  /** null = chưa biết */
  countOf(key: string): number | null {
    const counts = this.counts();
    return counts ? counts.get(key) ?? 0 : null;
  }

  summary(row: Row): string {
    const levels = [...row.levels].sort((a, b) => a - b);
    const contiguous = levels.length > 2 && levels.at(-1)! - levels[0] === levels.length - 1;
    const count = this.countOf(row.key);
    return [
      `Chuẩn ${row.hsk_version}`,
      `Cấp ${contiguous ? `${levels[0]}–${levels.at(-1)}` : levels.join(', ')}`,
      count === null ? '' : `${count.toLocaleString('vi-VN')} ${this.kind() === 'vocab' ? 'từ' : 'đề'}`,
    ].filter(Boolean).join(' · ');
  }

  // ---------------------------------------------------------------------------
  // Danh sách
  // ---------------------------------------------------------------------------
  async move(index: number, delta: -1 | 1) {
    const rows = [...this.rows()];
    const target = index + delta;
    if (target < 0 || target >= rows.length) return;
    [rows[index], rows[target]] = [rows[target], rows[index]];
    await this.write(this.collectionService.reorder(this.kind(), rows.map(r => r.key)));
  }

  async toggleVisible(row: Row) {
    const next = !row.is_visible;
    if (await this.write(this.collectionService.save(this.kind(), { ...row, is_visible: next }, false))) {
      this.toast.success(next ? `Đã hiện "${row.title}".` : `Đã ẩn "${row.title}" khỏi trang học viên.`);
    }
  }

  async remove(row: Row) {
    if (!confirm(`Xoá bộ "${row.title}"?`)) return;
    if (await this.write(this.collectionService.remove(this.kind(), row.key))) {
      this.toast.success(`Đã xoá "${row.title}".`);
    }
  }

  /** Ghi rồi tải lại danh sách từ DB (kể cả khi lỗi: người khác có thể vừa sửa) */
  private async write(request: Promise<{ error?: string }>): Promise<boolean> {
    if (this.busy()) return false;
    this.busy.set(true);
    const { error } = await request;
    await this.load();
    this.busy.set(false);
    if (error) this.toast.error(error);
    return !error;
  }

  // ---------------------------------------------------------------------------
  // Thêm / sửa
  // ---------------------------------------------------------------------------
  openCreate() {
    this.creating.set(true);
    this.openForm({ ...EMPTY_ROW, levels: versionLevels('3.0') });
  }

  openEdit(row: Row) {
    this.creating.set(false);
    this.openForm({ ...row });
  }

  private openForm(row: Row) {
    this.formError.set(null);
    this.form.set(row);
    this.dialog().nativeElement.showModal();
  }

  closeForm() {
    this.dialog().nativeElement.close();
  }

  patch(changes: Partial<Row>) {
    this.form.update(f => (f ? { ...f, ...changes } : f));
  }

  setVersion(version: HskVersion) {
    const allowed = versionLevels(version);
    const levels = (this.form()?.levels ?? []).filter(l => allowed.includes(l));
    this.patch({ hsk_version: version, levels: levels.length ? levels : allowed });
  }

  toggleLevel(level: number) {
    const levels = this.form()?.levels ?? [];
    this.patch({ levels: levels.includes(level) ? levels.filter(l => l !== level) : [...levels, level].sort((a, b) => a - b) });
  }

  async submit() {
    const form = this.form();
    if (!form || this.busy()) return;
    if (!form.title.trim() || !form.short_label.trim()) {
      this.formError.set('Nhập tên bộ và tên ngắn.');
      return;
    }
    if (form.levels.length === 0) {
      this.formError.set('Chọn ít nhất một cấp.');
      return;
    }
    const data: Row = {
      ...form,
      key: this.creating() ? collectionKey(form.short_label, this.rows().map(r => r.key)) : form.key,
      merge_advanced: form.merge_advanced && this.canMerge(),
    };
    this.busy.set(true);
    this.formError.set(null);
    const { error } = await this.collectionService.save(this.kind(), this.kind() === 'vocab' ? data : toExamCollection(data), this.creating());
    if (!error) await this.load();
    this.busy.set(false);
    if (error) {
      this.formError.set(error);
      return;
    }
    this.closeForm();
    this.toast.success(`Đã lưu "${data.title.trim()}".`);
  }

  // ---------------------------------------------------------------------------
  // Thứ tự đề trong bộ
  // ---------------------------------------------------------------------------
  async toggleExams(row: Row) {
    if (this.openKey() === row.key) {
      this.openKey.set(null);
      return;
    }
    this.openKey.set(row.key);
    this.exams.set([]);
    await this.loadExams(row.key);
  }

  private async loadExams(key: string) {
    this.examsLoading.set(true);
    const list = await this.examService.getExams({ collection: key });
    if (this.openKey() !== key) return;
    this.exams.set(list);
    this.examsLoading.set(false);
  }

  async moveExam(items: Exam[], index: number, delta: -1 | 1) {
    const target = index + delta;
    const key = this.openKey();
    if (target < 0 || target >= items.length || this.busy() || !key) return;
    const next = [...items];
    [next[index], next[target]] = [next[target], next[index]];
    this.busy.set(true);
    const { error } = await this.collectionService.reorderExams(next.map(e => e.id!));
    if (error) {
      this.toast.error(error);
      await this.loadExams(key);
    } else {
      this.exams.update(list => [...list.filter(e => e.hsk_level !== next[0].hsk_level), ...next]);
    }
    this.busy.set(false);
  }
}

function toExamCollection(row: Row): ExamCollection {
  const { key, title, short_label, badge, color, subtitle, hsk_version, levels, is_visible } = row;
  return { key, title, short_label, badge, color, subtitle, hsk_version, levels, is_visible };
}
