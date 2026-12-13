/** Số chữ Hán trong bài viết, không tính dấu câu. Cách đếm phải khớp server/openai-grading.mjs. */
export function countHanCharacters(text: string | null | undefined): number {
  return text?.match(/\p{Script=Han}/gu)?.length ?? 0;
}
