import { createHash } from 'node:crypto'

export function cleanText(value = '') {
  return String(value).replace(/<[^>]+>/g, ' ').replace(/&[a-z]+;/gi, ' ').replace(/\s+/g, ' ').trim()
}

export function normalizedTitle(value = '') {
  return cleanText(value).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
}

export function fingerprint(candidate) {
  const identity = candidate.doi
    ? `doi:${candidate.doi.toLowerCase()}`
    : candidate.arxivId
      ? `arxiv:${candidate.arxivId.toLowerCase()}`
      : `${candidate.track}:${normalizedTitle(candidate.title)}`
  return createHash('sha256').update(identity).digest('hex')
}

export function titleSimilarity(left, right) {
  const a = new Set(normalizedTitle(left).split(' ').filter(Boolean))
  const b = new Set(normalizedTitle(right).split(' ').filter(Boolean))
  if (!a.size || !b.size) return 0
  const intersection = [...a].filter(token => b.has(token)).length
  return intersection / Math.max(a.size, b.size)
}

export function deduplicate(candidates) {
  const rows = new Map()
  for (const candidate of candidates) {
    const key = fingerprint(candidate)
    const existing = rows.get(key)
    if (!existing || cleanText(candidate.abstract).length > cleanText(existing.abstract).length) {
      rows.set(key, { ...candidate, fingerprint: key })
    }
  }
  return [...rows.values()]
}
