import { config } from '../config.mjs'
import { cleanText } from './normalize.mjs'

const trackQueries = {
  english: 'second language listening speaking learning',
  expression: 'oral communication public speaking explanation',
  psychology: 'cognitive bias emotion regulation habit formation'
}

async function fetchJson(url) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const response = await fetch(url, { headers: { 'User-Agent': config.userAgent, Accept: 'application/json' } })
    if (response.ok) return response.json()
    if (response.status !== 429 || attempt === 2) throw new Error(`${response.status} ${response.statusText}: ${url}`)
    const retryAfter = Math.min(5000, Number(response.headers.get('retry-after') || attempt + 1) * 1000)
    await new Promise(resolve => setTimeout(resolve, retryAfter))
  }
}

function abstractFromIndex(index) {
  if (!index) return ''
  return Object.entries(index).flatMap(([word, positions]) => positions.map(position => [position, word]))
    .sort((a, b) => a[0] - b[0]).map(([, word]) => word).join(' ')
}

function dateParts(value) {
  const parts = value?.['date-parts']?.[0]
  return parts?.length ? `${parts[0]}-${String(parts[1] || 1).padStart(2, '0')}-${String(parts[2] || 1).padStart(2, '0')}` : null
}

async function collectExpression(limit) {
  const params = new URLSearchParams({ 'query.title': '"public speaking"', filter: 'has-abstract:true',
    rows: String(limit), select: 'DOI,title,abstract,published,author,URL,type' })
  if (config.contactEmail) params.set('mailto', config.contactEmail)
  const data = await fetchJson(`https://api.crossref.org/works?${params}`)
  return (data.message?.items || []).map(item => ({
    track: 'expression', doi: item.DOI, title: cleanText(item.title?.[0]), abstract: cleanText(item.abstract),
    publishedAt: dateParts(item.published), sourceName: 'Crossref', sourceUrl: item.URL || `https://doi.org/${item.DOI}`,
    collector: 'crossref', authors: (item.author || []).map(author => [author.given, author.family].filter(Boolean).join(' '))
  })).filter(item => item.doi && item.title && item.abstract)
}

async function collectOpenAlex(track, query, limit) {
  const params = new URLSearchParams({ search: query, filter: 'has_doi:true,has_abstract:true',
    sort: 'publication_date:desc', 'per-page': String(limit) })
  const data = await fetchJson(`https://api.openalex.org/works?${params}`)
  return (data.results || []).map(item => ({
    track,
    doi: String(item.doi || '').replace(/^https:\/\/doi\.org\//, ''),
    title: cleanText(item.title || item.display_name),
    abstract: cleanText(abstractFromIndex(item.abstract_inverted_index)),
    publishedAt: item.publication_date,
    sourceName: 'OpenAlex',
    sourceUrl: item.id,
    collector: 'openalex',
    authors: (item.authorships || []).map(row => row.author?.display_name).filter(Boolean)
  })).filter(item => item.doi && item.title && item.abstract)
}

async function collectAiPapers(limit) {
  const rows = await fetchJson(`https://huggingface.co/api/daily_papers?sort=publishedAt&limit=${limit}`)
  return rows.map(({ paper }) => ({
    track: 'ai', arxivId: paper.id, title: cleanText(paper.title),
    abstract: cleanText(paper.summary || paper.ai_summary), publishedAt: paper.publishedAt,
    sourceName: 'Hugging Face Daily Papers', sourceUrl: `https://huggingface.co/papers/${paper.id}`,
    authors: (paper.authors || []).map(author => author.name).filter(Boolean)
  })).filter(item => item.arxivId && item.title && item.abstract)
}

export async function collectAll({ perTrack = 6 } = {}) {
  const tasks = [collectAiPapers(perTrack)]
  for (const [track, query] of Object.entries(trackQueries)) {
    tasks.push(track === 'expression' ? collectExpression(perTrack) : collectOpenAlex(track, query, perTrack))
    await new Promise(resolve => setTimeout(resolve, 350))
  }
  const settled = await Promise.allSettled(tasks)
  return {
    candidates: settled.flatMap(result => result.status === 'fulfilled' ? result.value : []),
    errors: settled.flatMap(result => result.status === 'rejected' ? [String(result.reason)] : [])
  }
}
