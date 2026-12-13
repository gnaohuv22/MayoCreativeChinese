// PGlite với schema đề thi đến hết migration 035 — dùng chung cho các bài test chấm AI.
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

export const read = path => readFileSync(path, 'utf8');
export const uuid = n => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;

export async function createExamDb({ students = [] } = {}) {
  const db = new PGlite();
  const sql = (query, args = []) => db.query(query, args).then(r => r.rows);
  const rpc = (name, args) =>
    sql(`select public.${name}(${args.map((_, i) => '$' + (i + 1)).join(',')}) as value`, args)
      .then(rows => rows.map(row => row.value));
  const setActor = async (role, id, staff = false) => {
    await db.exec(`reset role; set test.uid='${id}'; set test.staff='${staff}'; set role ${role}`);
  };
  await db.exec(read('scripts/security/exam-fixture.sql'));
  await db.exec(read('src/app/features/exams/data/001-exam-schema.sql').replace(/CREATE EXTENSION[^;]*;/i, ''));
  await db.exec(read('src/app/features/exams/data/006-exam-part-stimulus.sql'));
  const classes = read('src/app/features/classes/data/019-classes-students.sql');
  await db.exec(classes.slice(classes.indexOf('create table if not exists public.exam_attempts ('),
    classes.indexOf('create index if not exists idx_exam_attempts_student')));
  const content = read('src/app/features/admin/data/017-content-visibility.sql');
  await db.exec(content.slice(content.indexOf('create or replace function public.save_full_exam('),
    content.indexOf('-- Nhãn tiếng Việt')));
  await db.exec(`
    alter table exams add column visibility text default 'private';
    create role service_role;
    create function public.check_rest_proxy() returns void language sql as 'select null::void';
    create table public.permissions(id text primary key, label text, description text, grp text, sort_order int);
    create table public.roles(id text primary key, label text, description text, sort_order int);
    create table public.role_permissions(role_id text, permission text, primary key(role_id,permission));
    insert into public.roles(id) values ('admin');
    grant select, update on exams to authenticated;
    grant select on exam_questions, exam_attempts to authenticated;
    create schema storage;
    grant usage on schema storage to authenticated, service_role;
    create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects(bucket_id text references storage.buckets, name text, created_at timestamptz default now(),
      primary key(bucket_id, name));
    alter table storage.objects enable row level security;
    grant select, insert, update, delete on storage.objects to authenticated;
  `);
  for (const id of students) await sql('insert into student_profiles(user_id) values ($1)', [id]);
  await db.exec(read('src/app/features/classes/data/035-exam-integrity.sql'));
  return { db, sql, rpc, setActor };
}

/** Áp dụng 036 → 039 theo đúng thứ tự phát hành. */
export async function applyAiGradingMigrations(db) {
  await db.exec('begin');
  await db.exec(read('src/app/features/classes/data/036-ai-exam-grading.sql'));
  await db.exec('commit');
  await db.exec(read('src/app/features/classes/data/037-legacy-exams-without-ai-confirmation.sql'));
  await db.exec(read('src/app/features/classes/data/038-writing-without-ai.sql'));
  await db.exec(read('src/app/features/exams/data/039-speaking-grading.sql'));
}
