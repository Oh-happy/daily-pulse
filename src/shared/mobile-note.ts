import type { QuickNote } from './types';

export function mobileNotePatch(original: QuickNote, edited: Partial<QuickNote>) {
  return {
    updatedAt: original.updatedAt,
    ...(edited.content !== original.content && { content: edited.content }),
    ...(edited.category !== original.category && { category: edited.category }),
    ...(JSON.stringify(edited.tags) !== JSON.stringify(original.tags) && { tags: edited.tags })
  };
}
