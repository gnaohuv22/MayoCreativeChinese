import { inject } from '@angular/core';
import { CanActivateFn, CanMatchFn, Router, Routes } from '@angular/router';
import { findVocabCollection, parseLevelParam } from './models/vocab-card.model';
import type { VocabGrouping } from './models/vocab-card.model';
import { CollectionService } from '../collections/services/collection.service';
import { VocabService } from './services/vocab.service';
import { isLockedAccess } from '../../components/shared/visibility/content-visibility';

/** Cấp không hợp lệ / bản nháp / nội bộ / chưa có dữ liệu mở bằng link → về trang chọn cấp (hiện "Sắp ra mắt") */
const levelOpenGuard: CanActivateFn = async route => {
  const collection = route.paramMap.get('collection') ?? '';
  const router = inject(Router);
  const config = findVocabCollection(collection);
  if (!config) {
    return router.createUrlTree(['/flashcards']);
  }

  const levelParam = route.paramMap.get('level') ?? '';
  if (!config.levelParams.includes(levelParam)) {
    return router.createUrlTree(['/flashcards', collection]);
  }

  const vocabService = inject(VocabService);
  let counts: Map<number, number>;
  let access: Awaited<ReturnType<VocabService['accessResolver']>>;
  try {
    [counts, access] = await Promise.all([
      vocabService.getLevelCounts(collection),
      vocabService.accessResolver(),
    ]);
  } catch {
    // Máy chủ bận: không đẩy về trang chọn cấp (sẽ hiện như "Sắp ra mắt") — RLS vẫn chặn thẻ không được xem
    return true;
  }

  const levelAccess = access(collection, levelParam);
  if (isLockedAccess(levelAccess)) {
    return router.createUrlTree(['/flashcards', collection]);
  }

  const count = parseLevelParam(levelParam).reduce((sum, l) => sum + (counts.get(l) ?? 0), 0);
  if (count === 0 && levelAccess !== 'staff') {
    return router.createUrlTree(['/flashcards', collection]);
  }

  return true;
};

const levelPicker = () =>
  import('./pages/vocab-level-picker/vocab-level-picker').then(m => m.VocabLevelPickerComponent);
const groupPicker = () =>
  import('./pages/vocab-lesson-picker/vocab-lesson-picker').then(m => m.VocabLessonPickerComponent);
const study = () =>
  import('./pages/flashcard-study/flashcard-study').then(m => m.FlashcardStudyComponent);
const list = () =>
  import('./pages/vocab-list/vocab-list').then(m => m.VocabListComponent);
const quiz = () =>
  import('./pages/vocab-quiz/vocab-quiz').then(m => m.VocabQuizComponent);

/** Bộ có thật (đã nạp danh sách bộ) và đúng cách chia nhóm của nhánh route */
function collectionMatch(...groupings: VocabGrouping[]): CanMatchFn {
  return async (_route, segments) => {
    await inject(CollectionService).loadVocab();
    const config = findVocabCollection(segments[0]?.path);
    return !!config && groupings.includes(config.grouping);
  };
}

const canActivate = [levelOpenGuard];

export const flashcardRoutes: Routes = [
  // Hub trung tâm — danh sách bộ sưu tập
  {
    path: '',
    pathMatch: 'full',
    loadComponent: () =>
      import('./pages/flashcard-hub/flashcard-hub').then(m => m.FlashcardHubComponent),
  },

  // Địa chỉ cũ
  { path: 'manage', redirectTo: '/admin/vocab', pathMatch: 'full' },
  { path: 'hsk/:level', redirectTo: 'combined/:level', pathMatch: 'full' },

  { path: ':collection', loadComponent: levelPicker, canMatch: [collectionMatch(null, 'lesson', 'topic')] },

  // Bộ không chia nhỏ: chọn cấp → flashcard / bảng / trắc nghiệm
  {
    path: ':collection/:level',
    canMatch: [collectionMatch(null)],
    canActivate,
    children: [
      { path: '', pathMatch: 'full', loadComponent: study },
      { path: 'list', loadComponent: list },
      { path: 'quiz', loadComponent: quiz },
    ],
  },

  // Bộ chia theo bài học / chủ đề: chọn cấp → chọn nhóm → flashcard / trắc nghiệm
  {
    path: ':collection/:level',
    canMatch: [collectionMatch('lesson', 'topic')],
    canActivate,
    children: [
      { path: '', pathMatch: 'full', loadComponent: groupPicker },
      { path: 'all', loadComponent: study },
      { path: 'all/quiz', loadComponent: quiz },
      { path: 'lesson/:lesson', loadComponent: study },
      { path: 'lesson/:lesson/quiz', loadComponent: quiz },
      { path: 'topic/:topic', loadComponent: study },
      { path: 'topic/:topic/quiz', loadComponent: quiz },
      { path: 'list', loadComponent: list },
    ],
  },

  // Bộ đã xoá / đang ẩn
  { path: '**', redirectTo: '/flashcards' },
];
