import { minimalTextReplacement, type TextReplacement } from './core';

export function formatEdits(before: string, after: string): TextReplacement[] {
  const outer = minimalTextReplacement(before, after);
  if (!outer) return [];
  const original = before.slice(outer.start, outer.end);
  const target = outer.text;
  const tokens = (text: string) => Array.from(text.matchAll(/[\p{L}\p{M}\p{N}_]+|[^\s]/gu));
  const left = tokens(original);
  const right = tokens(target);
  const edits: TextReplacement[] = [];
  let from = 0;
  let to = 0;
  const gap = (end: number, next: number) => {
    const edit = minimalTextReplacement(original.slice(from, end), target.slice(to, next));
    if (edit) edits.push({ start: outer.start + from + edit.start, end: outer.start + from + edit.end, text: edit.text });
  };
  const anchor = (oldIndex: number, newIndex: number) => {
    const oldToken = left[oldIndex];
    const newToken = right[newIndex];
    gap(oldToken.index, newToken.index);
    from = oldToken.index + oldToken[0].length;
    to = newToken.index + newToken[0].length;
  };
  let oldIndex = 0;
  let newIndex = 0;
  let oldEnd = left.length;
  let newEnd = right.length;
  while (oldEnd && newEnd && left[oldEnd - 1][0] === right[newEnd - 1][0]) { oldEnd--; newEnd--; }
  const nextPositions = (items: RegExpExecArray[], end: number) => {
    const positions = new Map<string, number>();
    for (let index = 0; index < end; index++) positions.set(items[index][0], index);
    return positions;
  };
  // Formatting usually changes only gaps. Resynchronize after token changes
  // without a quadratic comparison on long or repetitive documents.
  const oldLast = nextPositions(left, oldEnd);
  const newLast = nextPositions(right, newEnd);
  while (oldIndex < oldEnd && newIndex < newEnd) {
    const oldText = left[oldIndex][0];
    const newText = right[newIndex][0];
    if (oldText === newText) anchor(oldIndex++, newIndex++);
    else if ((newLast.get(oldText) ?? -1) < newIndex) oldIndex++;
    else if ((oldLast.get(newText) ?? -1) < oldIndex) newIndex++;
    else { oldIndex++; newIndex++; }
  }
  while (oldEnd < left.length) anchor(oldEnd++, newEnd++);
  gap(original.length, target.length);
  return edits;
}
