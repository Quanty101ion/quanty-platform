/** Format a public bot post with a Russian block, then an English block. */
export function bilingual(ru: string, en: string): string {
  return `🇷🇺 RU\n${ru}\n\n🇬🇧 EN\n${en}`;
}
