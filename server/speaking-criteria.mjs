// Tiêu chí và trọng số chấm nói. Đổi ở đây khi giáo viên chốt thang điểm mới: bài đã chấm
// lưu kèm nhãn và trọng số cũ nên không bị ảnh hưởng. Tổng trọng số mỗi dạng phải bằng 100.
export const SPEAKING_CRITERIA = {
  spoken_response: [
    { key: 'content', label: 'Nội dung', weight: 40,
      guide: 'trả lời đúng và đủ yêu cầu của đề, từ vựng và ngữ pháp phù hợp cấp HSK' },
    { key: 'pronunciation_tones', label: 'Phát âm và thanh điệu', weight: 35,
      guide: 'thanh mẫu, vận mẫu, thanh điệu và biến điệu nghe trực tiếp từ bản ghi' },
    { key: 'fluency', label: 'Độ trôi chảy', weight: 25,
      guide: 'tốc độ, ngắt nghỉ, từ đệm, lặp từ và tự sửa' },
  ],
  spoken_translation: [
    { key: 'meaning', label: 'Độ chính xác về nghĩa', weight: 60,
      guide: 'truyền đạt đúng và đủ ý của câu tiếng Việt, chấp nhận cách dịch khác bản mẫu nếu đúng nghĩa' },
    { key: 'delivery', label: 'Cách thể hiện', weight: 40,
      guide: 'phát âm, thanh điệu và độ trôi chảy nghe trực tiếp từ bản ghi' },
  ],
};
