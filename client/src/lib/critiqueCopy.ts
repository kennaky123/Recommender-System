export function formatRelaxedMessage(constraints: string[]): string {
  const unique = Array.from(
    new Set(constraints.map((c) => c.trim()).filter(Boolean))
  );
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
