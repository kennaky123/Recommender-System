import type { CritiqueRequest } from '../types';

export function formatRelaxedMessage(constraints: string[]): string {
  const seen = new Set<string>();
  const unique: string[] = [];

  for (const raw of constraints) {
    const normalized = raw.replace(/\s+/g, ' ').trim();
    if (!normalized) continue;
    const dedupKey = normalized.toLowerCase();
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    unique.push(normalized);
  }

  if (unique.length === 0) return '';

  const proseMessages: string[] = [];
  const keyLabels: string[] = [];

  for (const item of unique) {
    if (/^Đã\s/i.test(item) || /\s/.test(item)) {
      proseMessages.push(item);
      continue;
    }
    if (item.includes('preferHiddenGem')) {
      keyLabels.push('ưu tiên phim ít phổ biến');
    } else if (item.includes('minYear')) {
      keyLabels.push('mốc năm phát hành');
    } else if (item.includes('maxRuntime')) {
      keyLabels.push('giới hạn thời lượng');
    } else if (item.includes('secondary') || item.includes('fallback')) {
      keyLabels.push('một số tiêu chí phụ');
    } else {
      keyLabels.push(item);
    }
  }

  const parts: string[] = [...proseMessages];
  if (keyLabels.length > 0) {
    parts.push(
      `Đã nới lỏng nhẹ ${Array.from(new Set(keyLabels)).join(', ')} để giữ đủ lựa chọn phù hợp cho bạn.`
    );
  }
  return parts.join(' • ');
}

export function countActiveCritiqueFilters(critique: CritiqueRequest): number {
  let count = 0;
  if (critique.maxRuntimeMinutes !== undefined) count += 1;
  if (critique.minYear !== undefined) count += 1;
  if (critique.preferHiddenGem) count += 1;
  if (critique.genre && critique.genre.trim() && critique.genre.trim().toUpperCase() !== 'ALL') {
    count += 1;
  }
  if (critique.mood && critique.mood !== 'all') count += 1;
  return count;
}

export function hasActiveCritiqueFilters(critique: CritiqueRequest): boolean {
  return countActiveCritiqueFilters(critique) > 0;
}
