# Chấm AI cho đề luyện tập

Dùng migration [036](../../src/app/features/classes/data/036-ai-exam-grading.sql). Migration [039](../../src/app/features/exams/data/039-speaking-grading.sql) (câu nói) đã chạy trên database chung từ 13/12/2026 nhưng chưa có tính năng nào dùng tới. Mỗi migration chạy trong một transaction. Kiểm thử trước trên database staging riêng. Chạy `npm run test:security`, `npm test -- --watch=false` và `npm run build` trước khi triển khai.

## Cách tính điểm câu viết

Quy tắc nằm trong `server/openai-grading.mjs`. AI chọn mức chất lượng và liệt kê lỗi, server tính điểm. Câu trả lời ngắn, đặt câu, điền từ và đề HSK 1: viết đúng là đủ điểm. Bảng dưới áp dụng cho đoạn văn, riêng ba dòng cuối áp dụng cho mọi câu.

| Chất lượng bài làm so với cấp HSK của đề | Điểm gốc |
|---|---|
| Đúng, tự nhiên, có chi tiết và cấu trúc ngang cấp của đề | 90–100% |
| Đúng nhưng đơn giản | 70–85% |
| Đúng nhưng từ và câu thấp hơn đề từ hai cấp (đề từ HSK 4) | 55–70% |
| Chỉ đáp ứng một phần, hoặc gần như câu nào cũng có lỗi | 40–65% |
| Bỏ dở hoặc khó hiểu | 10–40% |
| Lạc đề | 0–10% |

Sau đó trừ theo tổng thang điểm: sai chữ 2% mỗi lỗi, sai ngữ pháp 4% mỗi lỗi, thiếu mỗi 10% số chữ trừ 10%. Viết dài hơn yêu cầu không bị trừ. Đoạn văn từ HSK 3 phải có ít nhất hai kiểu nối ý (虽然…但是, 因为…所以, 先…然后...) mới được từ 90%. Câu có tiêu chí chấm riêng của giáo viên thì theo tiêu chí đó, không trừ tự động.

Câu chỉ có tranh và một từ (nhìn tranh, dùng từ đặt câu, HSK 3–4) chấm theo bộ quy tắc A của barem MCC bản 18/12/2026. AI chỉ báo dùng từ ra sao, câu sai gì so với tranh, câu có hoàn chỉnh không và các lỗi. Server cộng các mức trừ, sau đó áp mức trần thấp nhất và làm tròn đến 0,5 điểm. Barem ghi khoảng thì server dùng một số cố định trong khoảng đó.

| Barem | Điểm |
|---|---|
| Không dùng từ cho sẵn hoặc không có câu tiếng Trung | 0 |
| Không liên quan đến tranh | tối đa 20% |
| Dùng từ cho sẵn sai nghĩa, sai từ loại, sai cách dùng | tối đa 40% |
| Câu chưa hoàn chỉnh, hoặc quá ngắn (HSK 3: đến 4 chữ, HSK 4: đến 5 chữ) | tối đa 40% |
| Chỉ nêu tên vật (这是眼镜) | tối đa 60% |
| Câu còn ngắn (HSK 3: 5–6 chữ, HSK 4: 6–7 chữ) | tối đa 70% |
| Sai giới tính / độ tuổi / số lượng / hành động so với tranh | −40% / −30% / −20% / −30% |
| Dùng từ cho sẵn còn gượng (10–15%) | −12% |
| Ngữ pháp nhẹ (3–5%) / nặng (8–10%) | −4% / −9% mỗi lỗi |
| Dùng sai từ khác (5–10%) / viết pinyin, tiếng Việt thay chữ Hán (3–5%) | −8% / −4% mỗi chỗ |
| Sai chữ Hán / chữ phồn thể | −2% mỗi chữ, tối đa 10% / 5% |
| Thiếu dấu câu cuối câu hoặc dùng dấu câu không phải tiếng Trung | −5% một lần |

Nhận xét ghi rõ phần bị trừ và kèm một câu mẫu. Câu có tiêu chí riêng của giáo viên thì chấm theo tiêu chí đó.

Chấm thử bằng AI thật, không đụng tới database: `node scripts/ai/try-writing.mjs` (cần `OPENAI_API_KEY`).

## Cấu hình server

| Biến Vercel | Giá trị |
|---|---|
| `OPENAI_API_KEY` | Project key của project **HSK EXAM PLATFORM** (org MCC), không dùng admin key. Phí sử dụng tính vào org này. |
| `OPENAI_GRADING_MODEL` | Tùy chọn. Mặc định `gpt-6-luna`. Model phải hỗ trợ Responses API, ảnh đầu vào, structured output và `reasoning.effort: low`. |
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

Bài nộp trước migration giữ điểm cũ. Worker chỉ nhận nội dung cần chấm, gồm câu hỏi, ảnh của đề, bài làm, cấp HSK và tiêu chí. Yêu cầu gửi tới OpenAI đặt `store: false`. Các câu đã chấm trước đây giữ nguyên nhãn model cũ. Lịch chạy có thể tạm dừng bằng Supabase Cron khi cần xử lý sự cố, còn bài đã nộp và yêu cầu chấm lại được giữ trong database.
