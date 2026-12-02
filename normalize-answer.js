export function normalizeAnswer(word) {
  return word.normalize('NFKC').trim().replace(/[。！？.!?]+$/u, '').trim();
}
