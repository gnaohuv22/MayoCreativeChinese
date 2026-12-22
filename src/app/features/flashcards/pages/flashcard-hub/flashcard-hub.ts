import { Component, ChangeDetectionStrategy, inject, OnInit, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { NavHeaderComponent } from '../../../../components/shared/nav-header/nav-header';
import { VocabService } from '../../services/vocab.service';
import { CollectionService } from '../../../collections/services/collection.service';
import { COLLECTION_COLORS } from '../../../collections/models/collection.model';
import { ProgressService } from '../../services/progress.service';
import { ToastService } from '../../../../services/toast.service';
import { AppIconComponent } from '../../../../components/shared/icon/app-icon';
import { ComingSoonBadgeComponent } from '../../../../components/shared/badge/coming-soon-badge';
import { parseLevelParam, vocabCollections } from '../../models/vocab-card.model';
import type { VocabCollection } from '../../models/vocab-card.model';
import { accountLock, isLockedAccess, type AccountLock } from '../../../../components/shared/visibility/content-visibility';
import { AccessBadgeComponent } from '../../../../components/shared/visibility/access-badge';

export interface CollectionCardItem {
  key: VocabCollection;
  title: string;
  badge: string;
  badgeColor: string;
  description: string;
  /** num = tham số route `:level` ('1'…'9' hoặc '7-9'); count = số từ học được (0 = "Sắp ra mắt") */
  levels: { num: string; label: string; count: number; staffOnly: boolean; lock: AccountLock | null }[];
  route: string;
  totalCards: number;
  /** Có từ học được, hoặc bị khoá theo tài khoản (vẫn vào được trang chọn cấp để xem cách mở) */
  open: boolean;
  /** Không cấp nào học được vì cần đăng nhập / cấp quyền */
  lockedAs: AccountLock | null;
  highlightText: string;
}

@Component({
  selector: 'app-flashcard-hub',
  standalone: true,
  imports: [RouterLink, NavHeaderComponent, AppIconComponent, ComingSoonBadgeComponent, AccessBadgeComponent],
  templateUrl: './flashcard-hub.html',
  styleUrl: './flashcard-hub.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class FlashcardHubComponent implements OnInit {
  private vocabService = inject(VocabService);
  private readonly collectionService = inject(CollectionService);
  private progressService = inject(ProgressService);
  private toast = inject(ToastService);

  loading = signal(true);
  /** Không tải được số từ / mức hiển thị (máy chủ bận) — không hiện các bộ như "Sắp ra mắt" */
  loadFailed = signal(false);
  collections = signal<CollectionCardItem[]>([]);
  totalWordsInSystem = signal(0);
  /** Học viên đăng nhập: tiến độ lưu theo tài khoản */
  accountBacked = signal(false);
  /** Số bản ghi tiến độ cũ trên máy (để học viên đưa lên tài khoản) */
  localCount = signal(0);
  uploading = signal(false);

  async ngOnInit() {
    this.progressService.isAccountBacked().then(async backed => {
      this.accountBacked.set(backed);
      if (backed) this.localCount.set(await this.progressService.localRecordCount());
    });
    await this.loadCollections();
  }

  async loadCollections() {
    this.loading.set(true);
    this.loadFailed.set(false);
    try {
      const [access, allCounts] = await Promise.all([
        this.vocabService.accessResolver(),
        this.vocabService.getAllLevelCounts(),
        this.collectionService.loadVocab(),
      ]);

      const items = vocabCollections().filter(c => c.visible).map((config): CollectionCardItem => {
        const counts = allCounts.get(config.key);
        // Cấp bản nháp / nội bộ / học viên (với khách) tính như chưa có từ
        const levels = config.levelParams.map(param => {
          const levelAccess = access(config.key, param);
          const count = parseLevelParam(param).reduce((sum, l) => sum + (counts?.get(l) ?? 0), 0);
          return {
            num: param,
            label: `${config.levelPrefix} ${param}`,
            count: isLockedAccess(levelAccess) ? 0 : count,
            staffOnly: levelAccess === 'staff',
            lock: accountLock(levelAccess),
          };
        });
        // Bộ cộng dồn (cấp 2 gồm cả từ cấp 1…): tổng = cấp cao nhất học được
        const totalCards = config.cumulative
          ? Math.max(0, ...levels.map(l => l.count))
          : levels.reduce((sum, l) => sum + l.count, 0);
        const lockedAs = totalCards > 0 ? null : levels.find(l => l.lock)?.lock ?? null;
        return {
          key: config.key,
          title: config.title,
          badge: config.badge,
          badgeColor: COLLECTION_COLORS[config.color].badge,
          description: config.description,
          levels,
          route: `/flashcards/${config.key}`,
          totalCards,
          open: totalCards > 0 || lockedAs !== null,
          lockedAs,
          highlightText: config.highlight,
        };
      });
      this.totalWordsInSystem.set(items.reduce((sum, c) => sum + c.totalCards, 0));
      this.collections.set(items);
    } catch (err) {
      console.error('Error loading collections in hub', err);
      this.loadFailed.set(true);
    } finally {
      this.loading.set(false);
    }
  }

  async uploadLocal() {
    this.uploading.set(true);
    try {
      const count = await this.progressService.uploadLocalProgress();
      this.localCount.set(0);
      this.toast.success(`Đã đưa tiến độ của ${count} từ vào tài khoản.`);
    } catch (err) {
      this.toast.error(err instanceof Error ? err.message : 'Không đưa được tiến độ lên tài khoản.');
    } finally {
      this.uploading.set(false);
    }
  }
}
