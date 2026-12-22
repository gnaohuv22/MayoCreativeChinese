import { Routes } from '@angular/router';
import { CONTENT_PERMISSIONS, guestOnlyGuard, permissionGuard, staffGuard, studentGuard } from './services/admin.guard';
import type { AdminSiteComponent } from './features/admin/pages/admin-site/admin-site';
import type { AdminStoriesComponent } from './features/admin/pages/admin-stories/admin-stories';
import type { AdminCoursesComponent } from './features/admin/pages/admin-courses/admin-courses';

export const routes: Routes = [
  {
    // Trang chủ (landing) — chunk riêng, các trang khác không tải kèm
    path: '',
    pathMatch: 'full',
    loadComponent: () => import('./features/landing/landing').then(m => m.LandingComponent),
  },
  {
    // Trang chi tiết khóa học (public.site_courses, sửa ở /admin/courses)
    path: 'khoa-hoc/:slug',
    loadComponent: () =>
      import('./features/courses/pages/course-detail/course-detail').then(m => m.CourseDetailComponent),
  },
  {
    // Bài đăng "Câu chuyện học viên"
    path: 'bai-viet/:slug',
    loadComponent: () =>
      import('./features/posts/pages/story-detail/story-detail').then(m => m.StoryDetailComponent),
  },
  {
    path: 'admin/login',
    canActivate: [guestOnlyGuard],
    loadComponent: () =>
      import('./features/admin/pages/admin-login/admin-login').then(m => m.AdminLoginComponent),
  },
  {
    // Đăng nhập học viên — cùng component với trang quản trị, khác đối tượng
    path: 'dang-nhap',
    title: 'Đăng nhập học viên',
    data: { audience: 'student' },
    canActivate: [guestOnlyGuard],
    loadComponent: () =>
      import('./features/admin/pages/admin-login/admin-login').then(m => m.AdminLoginComponent),
  },
  {
    // Khách tự đăng ký: email + số điện thoại, hoặc Google (migration 021, 022)
    path: 'dang-ky',
    title: 'Đăng ký tài khoản',
    canActivate: [guestOnlyGuard],
    loadComponent: () =>
      import('./features/classes/pages/guest-register/guest-register').then(m => m.GuestRegisterComponent),
  },
  {
    path: 'chinh-sach-bao-mat',
    title: 'Chính sách bảo mật',
    data: { doc: 'privacy' },
    loadComponent: () => import('./features/legal/pages/legal-page/legal-page').then(m => m.LegalPageComponent),
  },
  {
    path: 'dieu-khoan-su-dung',
    title: 'Điều khoản sử dụng',
    data: { doc: 'terms' },
    loadComponent: () => import('./features/legal/pages/legal-page/legal-page').then(m => m.LegalPageComponent),
  },
  {
    path: 'quen-mat-khau',
    title: 'Quên mật khẩu',
    loadComponent: () =>
      import('./features/classes/pages/forgot-password/forgot-password').then(m => m.ForgotPasswordComponent),
  },
  {
    // Link trong thư khôi phục mật khẩu dẫn về đây
    path: 'dat-lai-mat-khau',
    title: 'Đặt lại mật khẩu',
    loadComponent: () =>
      import('./features/classes/pages/reset-password/reset-password').then(m => m.ResetPasswordComponent),
  },
  {
    // Học viên mở khu quản trị
    path: 'khong-co-quyen',
    title: 'Không có quyền truy cập',
    loadComponent: () => import('./features/admin/pages/forbidden/forbidden').then(m => m.ForbiddenComponent),
  },
  {
    // Đã dùng đủ 3 thiết bị (migration 026)
    path: 'thiet-bi',
    title: 'Thiết bị đăng nhập',
    loadComponent: () =>
      import('./features/classes/pages/device-limit/device-limit').then(m => m.DeviceLimitComponent),
  },
  {
    // Lần đầu đăng nhập Google
    path: 'hoan-tat-ho-so',
    title: 'Hoàn tất tài khoản',
    loadComponent: () =>
      import('./features/classes/pages/oauth-profile/oauth-profile').then(m => m.OauthProfileComponent),
  },
  {
    // Khu học viên (tài khoản do nhân sự tạo theo lớp)
    path: 'hoc-vien',
    canActivateChild: [studentGuard],
    children: [
      {
        path: '',
        title: 'Lớp của tôi',
        loadComponent: () =>
          import('./features/classes/pages/student-home/student-home').then(m => m.StudentHomeComponent),
      },
      {
        path: 'mat-khau',
        title: 'Đổi mật khẩu',
        loadComponent: () =>
          import('./features/classes/pages/student-password/student-password').then(m => m.StudentPasswordComponent),
      },
    ],
  },
  {
    // Khu quản trị: layout riêng (thanh bên), tách hẳn khỏi trang học viên
    path: 'admin',
    canActivate: [staffGuard],
    canActivateChild: [staffGuard],
    loadComponent: () =>
      import('./features/admin/layout/admin-shell/admin-shell').then(m => m.AdminShellComponent),
    children: [
      { path: '', pathMatch: 'full', redirectTo: 'dashboard' },
      {
        path: 'dashboard',
        title: 'Tổng quan',
        loadComponent: () =>
          import('./features/admin/pages/admin-dashboard/admin-dashboard').then(m => m.AdminDashboardComponent),
      },
      {
        path: 'exams',
        canActivate: [permissionGuard(...CONTENT_PERMISSIONS)],
        loadComponent: () =>
          import('./features/exams/pages/exam-manage/exam-manage').then(m => m.ExamManageComponent),
      },
      {
        path: 'exam-grading',
        title: 'Chấm bài',
        canActivate: [permissionGuard('exam.review')],
        loadComponent: () =>
          import('./features/exams/pages/exam-grading/exam-grading').then(m => m.ExamGradingComponent),
      },
      {
        path: 'exams/new',
        canActivate: [permissionGuard('content.create')],
        loadComponent: () =>
          import('./features/exams/pages/exam-editor/exam-editor').then(m => m.ExamEditorComponent),
      },
      {
        path: 'exams/:id/edit',
        canActivate: [permissionGuard('content.update')],
        loadComponent: () =>
          import('./features/exams/pages/exam-editor/exam-editor').then(m => m.ExamEditorComponent),
      },
      {
        path: 'classes',
        canActivate: [permissionGuard('class.manage')],
        loadComponent: () =>
          import('./features/classes/pages/class-list/class-list').then(m => m.ClassListComponent),
      },
      {
        path: 'classes/:id',
        canActivate: [permissionGuard('class.manage')],
        loadComponent: () =>
          import('./features/classes/pages/class-detail/class-detail').then(m => m.ClassDetailComponent),
      },
      {
        path: 'classes/:id/attempts/:attemptId',
        title: 'Bài làm',
        canActivate: [permissionGuard('class.manage')],
        loadComponent: () =>
          import('./features/classes/pages/attempt-detail/attempt-detail').then(m => m.AttemptDetailComponent),
      },
      {
        path: 'students',
        canActivate: [permissionGuard('student.manage')],
        loadComponent: () =>
          import('./features/classes/pages/student-list/student-list').then(m => m.StudentListComponent),
      },
      {
        path: 'profile',
        loadComponent: () =>
          import('./features/admin/pages/admin-profile/admin-profile').then(m => m.AdminProfileComponent),
      },
      {
        path: 'staff',
        canActivate: [permissionGuard('staff.manage')],
        loadComponent: () =>
          import('./features/admin/pages/admin-staff/admin-staff').then(m => m.AdminStaffComponent),
      },
      {
        path: 'roles',
        canActivate: [permissionGuard('role.manage')],
        loadComponent: () =>
          import('./features/admin/pages/admin-roles/admin-roles').then(m => m.AdminRolesComponent),
      },
      {
        path: 'activity',
        canActivate: [permissionGuard('activity.read')],
        loadComponent: () =>
          import('./features/admin/pages/admin-activity/admin-activity').then(m => m.AdminActivityComponent),
      },
      {
        path: 'site',
        title: 'Trang chủ',
        canActivate: [permissionGuard('site.manage')],
        canDeactivate: [(page: AdminSiteComponent) => page.confirmLeave()],
        loadComponent: () =>
          import('./features/admin/pages/admin-site/admin-site').then(m => m.AdminSiteComponent),
      },
      {
        path: 'stories',
        title: 'Câu chuyện học viên',
        canActivate: [permissionGuard('site.manage')],
        canDeactivate: [(page: AdminStoriesComponent) => page.confirmLeave()],
        loadComponent: () =>
          import('./features/admin/pages/admin-stories/admin-stories').then(m => m.AdminStoriesComponent),
      },
      {
        path: 'courses',
        title: 'Trang khóa học',
        canActivate: [permissionGuard('site.manage')],
        canDeactivate: [(page: AdminCoursesComponent) => page.confirmLeave()],
        loadComponent: () =>
          import('./features/admin/pages/admin-courses/admin-courses').then(m => m.AdminCoursesComponent),
      },
      {
        path: 'collections',
        title: 'Bộ sưu tập',
        canActivate: [permissionGuard(...CONTENT_PERMISSIONS)],
        loadComponent: () =>
          import('./features/collections/pages/admin-collections/admin-collections').then(m => m.AdminCollectionsComponent),
      },
      {
        path: 'vocab',
        canActivate: [permissionGuard(...CONTENT_PERMISSIONS)],
        loadComponent: () =>
          import('./features/flashcards/pages/flashcard-manage/flashcard-manage').then(m => m.FlashcardManageComponent),
      },
    ],
  },
  {
    path: 'flashcards',
    title: 'Flashcard',
    loadChildren: () =>
      import('./features/flashcards/flashcard.routes').then(m => m.flashcardRoutes),
  },
  {
    path: 'exams',
    title: 'Đề thi HSK',
    loadChildren: () =>
      import('./features/exams/exam.routes').then(m => m.examRoutes),
  },
  {
    path: '**',
    title: 'Không tìm thấy trang',
    loadComponent: () =>
      import('./features/not-found/not-found').then(m => m.NotFoundComponent),
  },
];
