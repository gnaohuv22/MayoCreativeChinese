# Chấm AI cho đề luyện tập

Câu chữ dùng migration [036](../../src/app/features/classes/data/036-ai-exam-grading.sql). Câu nói và dịch nói dùng thêm migration [039](../../src/app/features/exams/data/039-speaking-grading.sql), phải chạy **trước** khi triển khai frontend mới vì trang làm bài đọc cột `record_max_secs`. Worker và frontend bản cũ vẫn chạy bình thường sau khi có 039. Mỗi migration chạy trong một transaction. Kiểm thử trước trên database staging riêng. Chạy `npm run test:security`, `npm test -- --watch=false` và `npm run build` trước khi triển khai.

## Cấu hình server

| Biến Vercel | Giá trị |
|---|---|
| `OPENAI_API_KEY` | Project key của project **HSK EXAM PLATFORM** (org MCC), không dùng admin key. Phí sử dụng tính vào org này. |
| `OPENAI_GRADING_MODEL` | Tùy chọn. Mặc định `gpt-6-luna`. Model phải hỗ trợ Responses API, ảnh đầu vào, structured output và `reasoning.effort: low`. |
| `OPENAI_TRANSCRIBE_MODEL` | Tùy chọn. Mặc định `gpt-transcribe`. |
| `OPENAI_AUDIO_MODEL` | Tùy chọn. Mặc định `gpt-audio-1.5`. Model phải nhận `input_audio` MP3 và function calling qua Chat Completions. |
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

## Câu nói và dịch nói

Học viên ghi âm, trình duyệt đổi sang MP3 và tải vào bucket riêng tư `exam-recordings`. Mỗi lượt worker nhận thêm tối đa 3 câu ghi âm: chép lời, rồi nghe bản ghi để chấm từng tiêu chí. Điểm câu được tính từ trọng số trong [speaking-criteria.mjs](../../server/speaking-criteria.mjs):

| Dạng câu | Tiêu chí |
|---|---|
| Trả lời bằng lời nói | Nội dung 40, phát âm và thanh điệu 35, độ trôi chảy 25 |
| Dịch nói Việt → Trung | Nội dung 70, cách truyền đạt 30 (diễn đạt khác mà vẫn gần nghĩa chỉ tính vào phần 30) |

Khi đổi trọng số, sửa file này rồi triển khai lại. Bài đã chấm giữ nhãn và trọng số cũ. Bản ghi không nghe được lời nói được chuyển vào **Chấm bài**.

Bản ghi âm được xóa sau 90 ngày, bản không thuộc bài nộp nào sau 7 ngày. Tạo thêm một lịch chạy hằng ngày, dùng chung URL và secret với lịch chấm:

```sql
select cron.schedule(
  'exam-recordings-purge',
  '30 19 * * *', -- 02:30 giờ Việt Nam
  $job$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'exam_grading_worker_url'),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' ||
        (select decrypted_secret from vault.decrypted_secrets where name = 'exam_grading_cron_secret')
    ),
    body := '{"task":"purge_recordings"}'::jsonb,
    timeout_milliseconds := 55000
  );
  $job$
);
```

Mỗi lượt xóa tối đa 200 file. Thời hạn lưu nằm trong hàm `expired_exam_recordings` và phải khớp với chính sách bảo mật.

## Chấm thử bằng API thật

`node scripts/ai/try-grading.mjs` (cần `OPENAI_API_KEY`) tạo các bài nói mẫu bằng giọng máy với lỗi biết trước, rồi chấm bằng đúng code của worker. Script không đụng tới database. Bản ghi và báo cáo nằm trong `docs/grading-test`. Chạy lại mỗi khi đổi tiêu chí, prompt hoặc model. Script dùng model giọng đọc `gpt-4o-mini-tts`, OpenAI ngừng hỗ trợ ngày 06/01/2027.

Kết quả ngày 13/12/2026 với `gpt-audio-1.5`: điểm hai lượt chấm lệch nhau dưới 1 điểm trên thang 10. Model nhận ra bài sai thanh nhiều, nhưng vẫn bỏ sót một số âm, và hay sửa sai thanh của từ đã đọc đúng. Vì vậy nhận xét không nêu lỗi của từng âm, và điểm phát âm chỉ để tham khảo.

## Bật cho đề đầu tiên

1. Xác nhận worker trả thành công trên staging. Mỗi lượt worker đọc tối đa 8 câu đang chờ. Các câu lỗi tạm thời được thử lại, sau đó chuyển vào **Chấm bài** nếu hết lượt.
2. Trong trình sửa **HSK 3 3.0 - ĐỀ THI THỬ 01**, bật AI cho câu 66–70. Giữ cách chấm theo đáp án cho các câu còn lại. Có thể bổ sung tiêu chí về từ bắt buộc và tranh. Dùng ảnh từ bucket `exam-assets` trên cùng project.
3. Kiểm tra ở cuối đề rồi bấm **Xác nhận cách chấm và lưu đề**. Các đề cũ đủ cách chấm được tự kiểm tra khi chạy migration. Đề đang dùng nhưng thiếu đáp án cần được người sửa cấu hình và xác nhận trước khi nhận bài nộp mới.
4. Dùng tài khoản học viên thử để kiểm tra điểm và **Yêu cầu chấm lại**. Admin có quyền cấp vai trò **Người chấm bài** hoặc thêm quyền **Chấm lại bài thi** vào vai trò đã có.

Bài nộp trước migration giữ điểm cũ. Worker chỉ nhận nội dung cần chấm, gồm câu hỏi, ảnh của đề, bài làm, cấp HSK và tiêu chí. Yêu cầu gửi tới OpenAI đặt `store: false`. Các câu đã chấm trước đây giữ nguyên nhãn model cũ. Lịch chạy có thể tạm dừng bằng Supabase Cron khi cần xử lý sự cố, còn bài đã nộp và yêu cầu chấm lại được giữ trong database.
