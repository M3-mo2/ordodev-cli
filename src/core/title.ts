/** Pure helper deriving a session title from its first user message. */

export function deriveSessionTitle(text: string, maxLength = 60): string {
  const firstLine = text.split(/\r?\n/).map((line) => line.trim()).find((line) => line.length > 0) ?? '';
  const title = firstLine.slice(0, maxLength);
  return title.length > 0 ? title : 'New session';
}
