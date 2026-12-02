# Chấm AI cho đề luyện tập

Migration [036](../../src/app/features/classes/data/036-ai-exam-grading.sql) chạy sau các migration hiện tại, trong một transaction. Kiểm thử trước trên database staging riêng. Chạy `npm run test:security`, `npm test -- --watch=false` và `npm run build` trước khi triển khai.

## Cấu hình server

| Biến Vercel | Giá trị |
|---|---|
| `ANTHROPIC_API_KEY` | Khách tạo và nhập secret từ tài khoản Anthropic của mình. Phí sử dụng được Anthropic ghi vào tài khoản đó. |
| `ANTHROPIC_GRADING_MODEL` | Mặc định `claude-haiku-5-5`. |
| `SUPABASE_SERVICE_ROLE_KEY` | Service-role JWT của đúng database đang triển khai. |
| `SUPABASE_PROXY_SECRET` | Secret proxy đã dùng cho ứng dụng. |
| `SUPABASE_URL` | URL Supabase của môi trường dùng để gọi RPC và kiểm tra nguồn ảnh. Mặc định là project của MCC. |
| `EXAM_GRADING_CRON_SECRET` | Secret ngẫu nhiên từ 32 ký tự để xác thực lịch chạy. |

Đặt bí mật trong môi trường server. Dùng Supabase Vault để tạo hai mục `exam_grading_worker_url` (URL HTTPS của `/api/exam-grading` trên môi trường được phép chạy) và `exam_grading_cron_secret` (cùng giá trị secret chạy lịch). Bật Supabase Cron và extension `pg_net`, sau đó tạo job riêng cho mỗi database.

```sql
select cron.schedule(
  'exam-grading',
  '* * * * *',
  $job$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'exam_grading_worker_url'),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' ||
        (select decrypted_secret from vault.decrypted_secrets where name = 'exam_grading_cron_secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 55000
  )
  where exists (
    select 1 from public.exam_question_grades
    where source = 'pending' and review_reason is null and available_at <= now()
  );
  $job$
);
```

## Bật cho đề đầu tiên

1. Xác nhận worker trả thành công trên staging. Mỗi lượt worker đọc tối đa 8 câu đang chờ. Các câu lỗi tạm thời được thử lại, sau đó chuyển vào **Chấm bài** nếu hết lượt.
2. Trong trình sửa **HSK 3 3.0 - ĐỀ THI THỬ 01**, bật AI cho câu 66–70. Giữ cách chấm theo đáp án cho các câu còn lại. Có thể bổ sung tiêu chí về từ bắt buộc và tranh. Dùng ảnh từ bucket `exam-assets` trên cùng project.
3. Kiểm tra ở cuối đề rồi bấm **Xác nhận cách chấm và lưu đề**. Các đề cũ đủ cách chấm được tự kiểm tra khi chạy migration. Đề đang dùng nhưng thiếu đáp án cần được người sửa cấu hình và xác nhận trước khi nhận bài nộp mới.
4. Dùng tài khoản học viên thử để kiểm tra điểm và **Yêu cầu chấm lại**. Admin có quyền cấp vai trò **Người chấm bài** hoặc thêm quyền **Chấm lại bài thi** vào vai trò đã có.

Bài nộp trước migration giữ điểm cũ. Worker chỉ nhận nội dung cần chấm, gồm câu hỏi, ảnh của đề, bài làm, cấp HSK và tiêu chí. Lịch chạy có thể tạm dừng bằng Supabase Cron khi cần xử lý sự cố, còn bài đã nộp và yêu cầu chấm lại được giữ trong database.
