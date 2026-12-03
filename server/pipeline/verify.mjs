import { config } from '../config.mjs'
import { cleanText, titleSimilarity } from './normalize.mjs'

async function fetchText(url, accept) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const response = await fetch(url, { headers: { 'User-Agent': config.userAgent, Accept: accept } })
    if (response.ok) return response.text()
    if (response.status !== 429 || attempt === 2) throw new Error(`${response.status} ${response.statusText}: ${url}`)
    await new Promise(resolve => setTimeout(resolve, Math.min(5000, (attempt + 1) * 1000)))
  }
}

export async function verifyCandidate(candidate) {
  try {
    if (candidate.doi) {
      if (candidate.collector === 'crossref') {
        const url = `https://api.openalex.org/works/doi:${encodeURIComponent(candidate.doi)}`
        const work = JSON.parse(await fetchText(url, 'application/json'))
        const score = titleSimilarity(candidate.title, work.title || work.display_name)
        if (score < 0.6) return { ...candidate, verified: false, confidence: score, verificationScope: 'bibliographic_metadata_crosscheck', sources: [] }
        return { ...candidate, verified: true, confidence: Math.min(0.98, 0.75 + score * 0.2),
          verificationScope: 'bibliographic_metadata_crosscheck', sources: [
            { name: candidate.sourceName, url: candidate.sourceUrl, role: 'collector' },
            { name: 'OpenAlex', url: work.id, role: 'independent_metadata_check' }
          ] }
      }
      const mailto = config.contactEmail ? `?mailto=${encodeURIComponent(config.contactEmail)}` : ''
      const url = `https://api.crossref.org/works/${encodeURIComponent(candidate.doi)}${mailto}`
      const work = JSON.parse(await fetchText(url, 'application/json')).message
      const crossrefTitle = Array.isArray(work.title) ? work.title[0] : work.title
      const score = titleSimilarity(candidate.title, crossrefTitle)
      if (score < 0.6) return { ...candidate, verified: false, confidence: score, verificationScope: 'bibliographic_metadata_crosscheck', sources: [] }
      return { ...candidate, verified: true, confidence: Math.min(0.98, 0.75 + score * 0.2),
        verificationScope: 'bibliographic_metadata_crosscheck', sources: [
          { name: candidate.sourceName, url: candidate.sourceUrl, role: 'collector' },
          { name: 'Crossref', url: work.URL || `https://doi.org/${candidate.doi}`, role: 'independent_metadata_check' }
        ] }
    }
    if (candidate.arxivId) {
      const xml = await fetchText(`https://export.arxiv.org/api/query?id_list=${encodeURIComponent(candidate.arxivId)}`, 'application/atom+xml')
      const title = cleanText(xml.match(/<entry>[\s\S]*?<title>([\s\S]*?)<\/title>/)?.[1] || '')
      const score = titleSimilarity(candidate.title, title)
      if (score < 0.6) return { ...candidate, verified: false, confidence: score, verificationScope: 'bibliographic_metadata_crosscheck', sources: [] }
      return { ...candidate, verified: true, confidence: Math.min(0.98, 0.75 + score * 0.2),
        verificationScope: 'bibliographic_metadata_crosscheck', sources: [
          { name: candidate.sourceName, url: candidate.sourceUrl, role: 'collector' },
          { name: 'arXiv', url: `https://arxiv.org/abs/${candidate.arxivId}`, role: 'primary_record_check' }
        ] }
    }
  } catch (error) {
    return { ...candidate, verified: false, confidence: 0, verificationScope: 'verification_failed', verificationError: String(error), sources: [] }
  }
  return { ...candidate, verified: false, confidence: 0, verificationScope: 'missing_stable_identifier', sources: [] }
}
