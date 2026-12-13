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
  // Giáo viên chốt 13/12/2026: nội dung 70; diễn đạt khác mà vẫn gần nghĩa thì chỉ tính vào phần 30.
  spoken_translation: [
    { key: 'meaning', label: 'Nội dung', weight: 70,
      guide: 'truyền đạt đúng và đủ ý của câu tiếng Việt; cách nói khác bản mẫu mà vẫn gần nghĩa thì không trừ ở đây' },
    { key: 'delivery', label: 'Cách truyền đạt', weight: 30,
      guide: 'từ và cấu trúc câu sát, tự nhiên; phát âm, thanh điệu và độ trôi chảy nghe trực tiếp từ bản ghi' },
  ],
};
