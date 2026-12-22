import { Component, OnInit, ChangeDetectionStrategy, inject, signal, computed } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { ExamService } from '../../services/exam.service';
import type { Exam } from '../../models/exam.model';
import { CollectionService } from '../../../collections/services/collection.service';
import { COLLECTION_COLORS } from '../../../collections/models/collection.model';
import { ExamCardComponent } from '../../components/exam-card/exam-card';
import { AppIconComponent } from '../../../../components/shared/icon/app-icon';
import { NavHeaderComponent } from '../../../../components/shared/nav-header/nav-header';
import { ComingSoonBadgeComponent } from '../../../../components/shared/badge/coming-soon-badge';
import { AuthService } from '../../../../services/auth.service';
import { contentAccess, isLockedAccess, type ContentAccess, type ContentViewer } from '../../../../components/shared/visibility/content-visibility';
import { StudentService } from '../../../classes/services/student.service';

@Component({
  selector: 'app-exam-list',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink, ExamCardComponent, AppIconComponent, NavHeaderComponent, ComingSoonBadgeComponent],
  templateUrl: './exam-list.html',
  styleUrl: './exam-list.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ExamListComponent implements OnInit {
  private readonly router = inject(Router);
  private readonly examService = inject(ExamService);
  private readonly collectionService = inject(CollectionService);
  private readonly auth = inject(AuthService);

  /** Đề công khai + nội bộ (mọi bộ đề) — lọc phía client để đếm theo cấp */
  private listedExams = signal<Exam[]>([]);
  private readonly studentService = inject(StudentService);
  private viewer = signal<ContentViewer>({ staff: false, student: false });
  /** Chưa đăng nhập: nút làm bài chuyển sang đăng nhập */
  readonly signedIn = signal(false);
  /** Đề được gợi ý cho lớp của học viên đang đăng nhập */
  private suggestedIds = signal<Set<string>>(new Set());

  /** Khách: đề nội bộ hiện "Sắp ra mắt", đề học viên hiện nhãn "Học viên"; nhân sự: làm được như đề công khai */
  accessOf(exam: Exam): ContentAccess {
    return contentAccess(exam.visibility, this.viewer(), this.suggestedIds().has(exam.id ?? ''));
  }

  /** Đề làm được — dùng để đếm và bật/tắt cấp độ */
  private allExams = computed(() => this.listedExams().filter(e => !isLockedAccess(this.accessOf(e))));
  isLoading = signal<boolean>(true);
  loadFailed = signal(false);

  /** Bộ đang chọn; null = bộ đầu tiên có đề làm được */
  private readonly pickedCollection = signal<string | null>(null);
  selectedLevel = signal<number | 'all'>('all');

  /** Các bộ đề kèm số đề làm được */
  collections = computed(() => {
    const all = this.allExams();
    return this.collectionService.visibleExamCollections().map(c => ({
      ...c,
      badgeClass: COLLECTION_COLORS[c.color].badge,
      count: all.filter(e => e.collection === c.key).length,
    }));
  });

  selected = computed(() => {
    const list = this.collections();
    return list.find(c => c.key === this.pickedCollection()) ?? list.find(c => c.count > 0) ?? list.at(0) ?? null;
  });

  /** Bộ khác đang có đề — gợi ý khi bộ đang chọn chưa có đề */
  alternative = computed(() => this.collections().find(c => c.count > 0 && c.key !== this.selected()?.key) ?? null);

  availableLevels = computed<{ level: number; label: string; count: number }[]>(() => {
    const col = this.selected();
    if (!col) return [];
    const inCollection = this.allExams().filter(e => e.collection === col.key);
    const prefix = col.hsk_version === '2.0' ? 'HSK' : 'NEW HSK';
    return col.levels.map(level => ({
      level,
      label: `${prefix} ${level}`,
      count: inCollection.filter(e => e.hsk_level === level).length,
    }));
  });

  /** Đề làm được trước, đề "Sắp ra mắt" xếp sau */
  exams = computed(() => {
    const key = this.selected()?.key;
    const lvl = this.selectedLevel();
    const list = this.listedExams().filter(e => e.collection === key && (lvl === 'all' || e.hsk_level === lvl));
    const locked = (e: Exam) => (isLockedAccess(this.accessOf(e)) ? 1 : 0);
    return list.sort((a, b) => locked(a) - locked(b));
  });

  openCount = computed(() => this.exams().filter(e => !isLockedAccess(this.accessOf(e))).length);

  ngOnInit() {
    this.loadExams();
  }

  async loadExams() {
    this.isLoading.set(true);
    this.loadFailed.set(false);
    const [data] = await Promise.all([
      this.examService.getExams({ learner: true }).catch(() => {
        this.loadFailed.set(true);
        return [];
      }),
      this.collectionService.loadExams(),
      this.auth.ready.then(async () => {
        this.viewer.set(this.auth.viewer('exams'));
        this.signedIn.set(this.auth.isStaff() || this.auth.isLearner());
        if (this.auth.isStudent()) {
          const suggestions = await this.studentService.mySuggestions();
          this.suggestedIds.set(new Set(suggestions.flatMap(s => (s.exam_id ? [s.exam_id] : []))));
        }
      }),
    ]);
    this.listedExams.set(data);
    this.isLoading.set(false);
  }

  setCollection(key: string) {
    this.pickedCollection.set(key);
    this.selectedLevel.set('all');
  }

  setLevel(lvl: number | 'all') {
    this.selectedLevel.set(lvl);
  }

  startExam(item: Exam) {
    if (item.id) {
      this.router.navigate(['/exams', item.id, 'take']);
    }
  }
}
