export function moveQueueItem(ids: readonly string[], itemId: string, direction: -1 | 1): string[] {
  const from = ids.indexOf(itemId)
  const to = from + direction
  if (from < 0 || to < 0 || to >= ids.length)
    return [...ids]

  const reordered = [...ids]
  ;[reordered[from], reordered[to]] = [reordered[to], reordered[from]]
  return reordered
}

export function dropQueueItem(ids: readonly string[], sourceId: string, targetId: string): string[] {
  const from = ids.indexOf(sourceId)
  const to = ids.indexOf(targetId)
  if (from < 0 || to < 0 || from === to)
    return [...ids]

  const reordered = [...ids]
  const [moved] = reordered.splice(from, 1)
  reordered.splice(to, 0, moved)
  return reordered
}
