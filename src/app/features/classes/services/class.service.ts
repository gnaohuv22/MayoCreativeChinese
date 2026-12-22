import { Injectable } from '@angular/core';
import { getSupabase, sessionError, writeErrorMessage } from '../../../services/supabase.client';
import type {
  AttemptDetail,
  ClassAnnouncement,
  ClassInput,
  ClassOption,
  ClassSuggestion,
  CreatedStudent,
  ExamAttempt,
  GrantTerm,
  NewStudentRow,
  SchoolClass,
  StaffDirectoryEntry,
  Student,
  StudentProfileInput,
  StudentStatus,
  StudentVocabProgress,
  SuggestedExamInfo,
} from '../models/class.model';
import type { VocabCollection } from '../../flashcards/models/vocab-card.model';
import type { AccessModule } from '../../../components/shared/visibility/content-visibility';
import type { DeviceList } from '../../../services/auth.service';

const CLASS_COLUMNS =
  'id, code, name, course_slug, hsk_level, hsk_version, study_mode, start_date, end_date, schedule, max_students, notes, status, archived_at, created_at, updated_at, staff:class_staff(user_id, role), students:student_profiles(count)';
/** Các cách viết thường gặp của 1 số di động 0xxxxxxxxx: +84 / 84 / nhóm 4-3-3 bằng cách, chấm, gạch */
export function phoneSpellings(phone: string): string[] {
  if (!/^0\d{9}$/.test(phone)) return [phone];
  const rest = phone.slice(1);
  const [a, b, c] = [phone.slice(0, 4), phone.slice(4, 7), phone.slice(7)];
  return [phone, `+84${rest}`, `84${rest}`, `+84 ${rest}`, ...[' ', '.', '-'].map(sep => [a, b, c].join(sep))];
}

const STUDENT_COLUMNS =
  'user_id, username, full_name, birth_year, phone, email, parent_phone, notes, class_id, status, account_type, must_change_password, created_at, access_grants(module, expires_at, note)';
const SUGGESTION_COLUMNS =
  'id, class_id, kind, exam_id, collection, levels, note, created_at, exam:exams(id, title, hsk_level, hsk_version, visibility)';
export const ATTEMPT_COLUMNS =
  'id, student_id, class_id, exam_id, score, total_score, passing_score, correct_count, question_count, section_scores, time_spent_secs, submitted_at, grading_pending, has_ai_grading, exam:exams(title, hsk_level, hsk_version)';

type ClassRow = Omit<SchoolClass, 'student_count'> & { students: { count: number }[] };

function toClass(row: ClassRow): SchoolClass {
  const { students, ...rest } = row;
  return { ...rest, student_count: students?.[0]?.count ?? 0 };
}

/** Lỗi từ hàm SQL (raise exception) → câu hiện cho nhân sự */
function rpcError(error: { code?: string; message: string }): string {
  return error.code === '42501' && !/[À-ỹ]/.test(error.message) ? writeErrorMessage(error) : error.message;
}

/** Quản lý lớp học & học viên (khu quản trị) — mọi thao tác ghi đi qua hàm SQL migration 019 */
@Injectable({ providedIn: 'root' })
export class ClassService {
  private readonly supabase = getSupabase();

  // ---------------------------------------------------------------------------
  // Lớp học
  // ---------------------------------------------------------------------------
  /** Lớp người đang đăng nhập quản lý được (admin: mọi lớp) — RLS lọc sẵn */
  async listClasses(): Promise<{ data: SchoolClass[]; error?: string }> {
    const { data, error } = await this.supabase.from('classes').select(CLASS_COLUMNS).order('archived_at', { nullsFirst: true }).order('code');
    if (error) return { data: [], error: error.message };
    return { data: (data as unknown as ClassRow[]).map(toClass) };
  }

  async getClass(id: string): Promise<{ data: SchoolClass | null; error?: string }> {
    const { data, error } = await this.supabase.from('classes').select(CLASS_COLUMNS).eq('id', id).maybeSingle();
    if (error) return { data: null, error: error.message };
    return { data: data ? toClass(data as unknown as ClassRow) : null };
  }

  async saveClass(input: ClassInput): Promise<{ id?: string; error?: string }> {
    const expired = await sessionError();
    if (expired) return { error: expired };
    const { data, error } = await this.supabase.rpc('save_class', { p_class: input });
    return error ? { error: rpcError(error) } : { id: data as string };
  }

  async setArchived(id: string, archived: boolean): Promise<{ error?: string }> {
    const { error } = await this.supabase.rpc('set_class_archived', { p_class_id: id, p_archived: archived });
    return error ? { error: rpcError(error) } : {};
  }

  async deleteClass(id: string): Promise<{ error?: string }> {
    const { error } = await this.supabase.rpc('delete_class', { p_class_id: id });
    return error ? { error: rpcError(error) } : {};
  }

  async staffDirectory(): Promise<StaffDirectoryEntry[]> {
    const { data, error } = await this.supabase.rpc('list_staff_directory');
    if (error) console.error('list_staff_directory failed:', error);
    return (data ?? []) as StaffDirectoryEntry[];
  }

  async classOptions(): Promise<ClassOption[]> {
    const { data, error } = await this.supabase.rpc('list_class_options');
    if (error) console.error('list_class_options failed:', error);
    return (data ?? []) as ClassOption[];
  }

  // ---------------------------------------------------------------------------
  // Học viên
  // ---------------------------------------------------------------------------
  /** classId = null → mọi học viên người đang đăng nhập quản lý được */
  async listStudents(classId: string | null): Promise<{ data: Student[]; error?: string }> {
    let q = this.supabase.from('student_profiles').select(STUDENT_COLUMNS);
    if (classId) q = q.eq('class_id', classId);
    const { data, error } = await q.order('full_name');
    if (error) return { data: [], error: error.message };
    return { data: (data ?? []) as Student[] };
  }

  /**
   * Tài khoản người học có thể trùng với số điện thoại / email này (cảnh báo khi tạo tài khoản lớp trùng người).
   * Số đã lưu nguyên văn (học viên lớp) hoặc chuẩn hoá (khách) → tra theo các cách viết thường gặp; email không phân biệt hoa thường.
   * Bên gọi so lại bằng giá trị đã chuẩn hoá.
   */
  async findExistingLearners(phones: string[], emails: string[]): Promise<Pick<Student, 'username' | 'full_name' | 'phone' | 'email' | 'account_type'>[]> {
    const columns = 'username, full_name, phone, email, account_type';
    const phoneVariants = [...new Set(phones.flatMap(phoneSpellings))];
    // Giá trị trong or() đặt trong ngoặc kép; _ và % của ilike chỉ làm thừa kết quả, bên gọi lọc lại
    const emailFilter = emails.map(e => `email.ilike."${e.replace(/["\\]/g, '')}"`).join(',');
    const [byPhone, byEmail] = await Promise.all([
      phoneVariants.length ? this.supabase.from('student_profiles').select(columns).in('phone', phoneVariants) : Promise.resolve({ data: [], error: null }),
      emailFilter ? this.supabase.from('student_profiles').select(columns).or(emailFilter) : Promise.resolve({ data: [], error: null }),
    ]);
    if (byPhone.error || byEmail.error) console.error('Không kiểm tra được tài khoản trùng:', byPhone.error ?? byEmail.error);
    return [...(byPhone.data ?? []), ...(byEmail.data ?? [])] as Pick<Student, 'username' | 'full_name' | 'phone' | 'email' | 'account_type'>[];
  }

  async createStudents(classId: string, rows: NewStudentRow[]): Promise<{ data: CreatedStudent[]; error?: string }> {
    const expired = await sessionError();
    if (expired) return { data: [], error: expired };
    const { data, error } = await this.supabase.rpc('create_students', { p_class_id: classId, p_rows: rows });
    if (error) return { data: [], error: rpcError(error) };
    return { data: (data ?? []) as CreatedStudent[] };
  }

  async updateStudent(userId: string, input: StudentProfileInput): Promise<{ error?: string }> {
    const { error } = await this.supabase.rpc('update_student', { p_student: userId, p_data: input });
    return error ? { error: rpcError(error) } : {};
  }

  /** Cấp / gia hạn quyền Mayo+ (migration 024): còn hạn thì thời lượng cộng vào hạn hiện tại */
  async grantAccess(userIds: string[], modules: AccessModule[], term: GrantTerm, note: string): Promise<{ error?: string }> {
    const expired = await sessionError();
    if (expired) return { error: expired };
    const { error } = await this.supabase.rpc('grant_access', {
      p_students: userIds,
      p_modules: modules,
      p_until: 'until' in term ? term.until : null,
      p_duration: 'duration' in term ? term.duration : null,
      p_note: note,
    });
    return error ? { error: rpcError(error) } : {};
  }

  /** Thiết bị đăng nhập của 1 học viên (migration 026) */
  async studentDevices(userId: string): Promise<{ data?: DeviceList; error?: string }> {
    const { data, error } = await this.supabase.rpc('student_devices', { p_student: userId });
    return error ? { error: rpcError(error) } : { data: data as DeviceList };
  }

  /** Nhân sự gỡ thiết bị (không giới hạn số lần), thiết bị đó bị đăng xuất */
  async removeStudentDevice(userId: string, device: string): Promise<{ data?: DeviceList; error?: string }> {
    const expired = await sessionError();
    if (expired) return { error: expired };
    const { data, error } = await this.supabase.rpc('admin_remove_device', { p_student: userId, p_device: device });
    if (error) return { error: rpcError(error) };
    return (data as { ok: boolean }).ok ? { data: data as DeviceList } : { error: 'Thiết bị đã được gỡ.' };
  }

  async revokeAccess(userIds: string[], modules: AccessModule[]): Promise<{ error?: string }> {
    const expired = await sessionError();
    if (expired) return { error: expired };
    const { error } = await this.supabase.rpc('revoke_access', { p_students: userIds, p_modules: modules });
    return error ? { error: rpcError(error) } : {};
  }

  async moveStudents(userIds: string[], classId: string): Promise<{ error?: string }> {
    const { error } = await this.supabase.rpc('move_students', { p_students: userIds, p_class_id: classId });
    return error ? { error: rpcError(error) } : {};
  }

  async removeFromClass(userIds: string[]): Promise<{ error?: string }> {
    const { error } = await this.supabase.rpc('remove_students_from_class', { p_students: userIds });
    return error ? { error: rpcError(error) } : {};
  }

  async setStudentsStatus(userIds: string[], status: StudentStatus): Promise<{ error?: string }> {
    const { error } = await this.supabase.rpc('set_students_status', { p_students: userIds, p_status: status });
    return error ? { error: rpcError(error) } : {};
  }

  async resetStudentPassword(userId: string, password: string): Promise<{ error?: string }> {
    const { error } = await this.supabase.rpc('reset_student_password', { p_student: userId, p_new_password: password });
    return error ? { error: rpcError(error) } : {};
  }

  async deleteStudents(userIds: string[]): Promise<{ error?: string }> {
    const { error } = await this.supabase.rpc('delete_students', { p_students: userIds });
    return error ? { error: rpcError(error) } : {};
  }

  // ---------------------------------------------------------------------------
  // Thông báo & gợi ý
  // ---------------------------------------------------------------------------
  async listAnnouncements(classId: string): Promise<ClassAnnouncement[]> {
    const { data, error } = await this.supabase
      .from('class_announcements')
      .select('*')
      .eq('class_id', classId)
      .order('pinned', { ascending: false })
      .order('created_at', { ascending: false });
    if (error) console.error('Announcements query failed:', error);
    return (data ?? []) as ClassAnnouncement[];
  }

  async saveAnnouncement(item: Pick<ClassAnnouncement, 'class_id' | 'title' | 'body' | 'pinned'> & { id?: string }): Promise<{ error?: string }> {
    const expired = await sessionError();
    if (expired) return { error: expired };
    const payload = { class_id: item.class_id, title: item.title.trim(), body: item.body.trim(), pinned: item.pinned };
    const { error } = item.id
      ? await this.supabase.from('class_announcements').update(payload).eq('id', item.id)
      : await this.supabase.from('class_announcements').insert(payload);
    return error ? { error: writeErrorMessage(error) } : {};
  }

  async deleteAnnouncement(id: string): Promise<{ error?: string }> {
    const { error } = await this.supabase.from('class_announcements').delete().eq('id', id);
    return error ? { error: writeErrorMessage(error) } : {};
  }

  async listSuggestions(classId: string): Promise<ClassSuggestion[]> {
    const { data, error } = await this.supabase
      .from('class_suggestions')
      .select(SUGGESTION_COLUMNS)
      .eq('class_id', classId)
      .order('created_at');
    if (error) console.error('Suggestions query failed:', error);
    return (data ?? []) as unknown as ClassSuggestion[];
  }

  /** Đề gợi ý được cho lớp: mọi đề trừ bản nháp và đề thuộc bộ đang ẩn */
  async suggestableExams(): Promise<SuggestedExamInfo[]> {
    const { data, error } = await this.supabase
      .from('exams')
      .select('id, title, hsk_level, hsk_version, visibility, exam_collections!inner(is_visible)')
      .neq('visibility', 'private')
      .eq('exam_collections.is_visible', true)
      .order('hsk_version')
      .order('hsk_level')
      .order('title');
    if (error) console.error('Exams query failed:', error);
    return (data ?? []) as unknown as SuggestedExamInfo[];
  }

  async suggestExam(classId: string, examId: string, note = ''): Promise<{ error?: string }> {
    const { error } = await this.supabase.from('class_suggestions').insert({ class_id: classId, kind: 'exam', exam_id: examId, note });
    return error ? { error: error.code === '23505' ? 'Đề này đã được gợi ý cho lớp.' : writeErrorMessage(error) } : {};
  }

  async suggestVocab(classId: string, collection: VocabCollection, levels: number[], note = ''): Promise<{ error?: string }> {
    const { error } = await this.supabase
      .from('class_suggestions')
      .insert({ class_id: classId, kind: 'vocab', collection, levels, note });
    return error ? { error: error.code === '23505' ? 'Bộ từ vựng này đã được gợi ý cho lớp.' : writeErrorMessage(error) } : {};
  }

  async deleteSuggestion(id: string): Promise<{ error?: string }> {
    const { error } = await this.supabase.from('class_suggestions').delete().eq('id', id);
    return error ? { error: writeErrorMessage(error) } : {};
  }

  // ---------------------------------------------------------------------------
  // Kết quả
  // ---------------------------------------------------------------------------
  async listAttempts(classId: string): Promise<ExamAttempt[]> {
    const { data, error } = await this.supabase
      .from('exam_attempts')
      .select(ATTEMPT_COLUMNS)
      .eq('class_id', classId)
      .order('submitted_at', { ascending: false });
    if (error) console.error('Attempts query failed:', error);
    return (data ?? []) as unknown as ExamAttempt[];
  }

  /** data = null: không có bài này hoặc không phụ trách lớp. */
  async attemptDetail(attemptId: string): Promise<{ data: AttemptDetail | null; error: boolean }> {
    const { data, error } = await this.supabase.rpc('class_attempt_detail', { p_attempt_id: attemptId });
    if (error) console.error('class_attempt_detail failed:', error);
    return { data: (data ?? null) as AttemptDetail | null, error: !!error };
  }

  async vocabProgress(classId: string): Promise<StudentVocabProgress[]> {
    const { data, error } = await this.supabase.rpc('class_vocab_progress', { p_class_id: classId });
    if (error) console.error('class_vocab_progress failed:', error);
    return (data ?? []) as StudentVocabProgress[];
  }
}
