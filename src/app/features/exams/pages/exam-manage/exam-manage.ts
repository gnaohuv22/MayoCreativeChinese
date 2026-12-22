import { Component, OnInit, ChangeDetectionStrategy, inject, signal, computed } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { ExamService } from '../../services/exam.service';
import type { Exam, ExamFilter, HskVersion } from '../../models/exam.model';
import { StatCardComponent } from '../../../../components/shared/stat-card/stat-card';
import { ExamCardComponent } from '../../components/exam-card/exam-card';
import { AppIconComponent } from '../../../../components/shared/icon/app-icon';
import { CollectionService } from '../../../collections/services/collection.service';
import { ToastService } from '../../../../services/toast.service';
import { AuthService } from '../../../../services/auth.service';
import { VISIBILITY_LABELS, VISIBILITY_OPTIONS, type ContentVisibility } from '../../../../components/shared/visibility/content-visibility';

@Component({
  selector: 'app-exam-manage',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    RouterLink,
    StatCardComponent,
    ExamCardComponent,
    AppIconComponent,
  ],
  templateUrl: './exam-manage.html',
  styleUrl: './exam-manage.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ExamManageComponent implements OnInit {
  private readonly examService = inject(ExamService);
  private readonly collectionService = inject(CollectionService);
  private readonly toastService = inject(ToastService);
  private readonly auth = inject(AuthService);
  protected readonly canCreate = computed(() => this.auth.can('content.create'));
  protected readonly canUpdate = computed(() => this.auth.can('content.update'));
  protected readonly canDelete = computed(() => this.auth.can('content.delete'));

  protected readonly collections = this.collectionService.examCollections;
  protected readonly visibilityOptions = VISIBILITY_OPTIONS;
  exams = signal<Exam[]>([]);
  isLoading = signal<boolean>(true);

  filter: ExamFilter = {
    hsk_level: 'all',
    collection: 'all',
    visibility: 'all',
    searchQuery: '',
  };

  ngOnInit() {
    this.collectionService.loadExams();
    this.loadExams();
  }

  async loadExams() {
    this.isLoading.set(true);
    const data = await this.examService.getExams(this.filter);
    this.exams.set(data);
    this.isLoading.set(false);
  }

  resetFilters() {
    this.filter = {
      hsk_level: 'all',
      collection: 'all',
      visibility: 'all',
      searchQuery: '',
    };
    this.loadExams();
  }

  countByVersion(ver: HskVersion): number {
    return this.exams().filter(e => e.hsk_version === ver).length;
  }

  countByVisibility(visibility: ContentVisibility): number {
    return this.exams().filter(e => e.visibility === visibility).length;
  }

  /** id của đề đang đổi trạng thái hiển thị */
  savingVisibilityId = signal<string | null>(null);

  async setVisibility({ exam: item, visibility }: { exam: Exam; visibility: ContentVisibility }) {
    if (!item.id || this.savingVisibilityId()) return;
    this.savingVisibilityId.set(item.id);
    const res = await this.examService.setVisibility(item.id, visibility);
    this.savingVisibilityId.set(null);
    if (res.error) {
      this.toastService.error(`Không thể cập nhật trạng thái: ${res.error}`);
      return;
    }
    // Object mới để OnPush trong ExamCardComponent cập nhật ngay
    this.exams.update(list => list.map(e => e.id === item.id ? { ...e, visibility } : e));
    this.toastService.success(`Đã chuyển "${item.title}" sang ${VISIBILITY_LABELS[visibility]}.`);
  }

  /** id của đề đang được nhân bản */
  duplicatingId = signal<string | null>(null);

  async duplicateExam(item: Exam) {
    if (!item.id || this.duplicatingId()) return;
    this.duplicatingId.set(item.id);

    const res = await this.examService.duplicateExam(item.id);
    this.duplicatingId.set(null);

    if (res.error) {
      this.toastService.error(`Nhân bản đề thi thất bại: ${res.error}`);
      return;
    }
    this.toastService.success(`Đã tạo bản sao của "${item.title}" (bản nháp).`);
    await this.loadExams();
  }

  async deleteExam(item: Exam) {
    if (!item.id) return;
    const confirmed = confirm(`Bạn có chắc muốn xoá đề thi "${item.title}"? Tất cả câu hỏi và dữ liệu liên quan sẽ bị xoá vĩnh viễn.`);
    if (!confirmed) return;

    const res = await this.examService.deleteExam(item.id);
    if (!res.error) {
      this.exams.update(list => list.filter(e => e.id !== item.id));
      this.toastService.success(`Đã xoá đề thi "${item.title}" thành công.`);
    } else {
      this.toastService.error(`Xoá đề thi thất bại: ${res.error}`);
    }
  }
}
