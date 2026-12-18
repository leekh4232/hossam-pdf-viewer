// Korean particles after a word: 을/를 and 과/와 go by whether its last
// syllable ends in a consonant.

/** Whether the last letter of `word` is a Hangul syllable with a final consonant. */
function closed(word: string): boolean {
  const syllable = word.charCodeAt(word.length - 1) - 0xac00;
  return syllable >= 0 && syllable < 11172 && syllable % 28 !== 0;
}

/** 을 after a word that ends in a final consonant, else 를. */
export const objectMark = (word: string): string => (closed(word) ? '을' : '를');

/** 과 after a word that ends in a final consonant, else 와. */
export const andMark = (word: string): string => (closed(word) ? '과' : '와');
