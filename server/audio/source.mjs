import { cleanText } from '../pipeline/normalize.mjs'

// Older snapshots cut summaries at character 900. Only complete sentences
// may enter an excerpt. Keep internal decimal points and abbreviations.
export function sourceExcerpt(course) {
  const summary = cleanText(course.summary).replace(/\\[a-z]+\{\}/gi,'').replace(/[*#`]/g,'')
  const words = []
  for (const {segment} of new Intl.Segmenter('en', {granularity:'sentence'}).segment(summary)) {
    if (!/[.!?。！？]["”)]?$/.test(segment.trim())) continue
    if (words.join(' ').length + segment.length > 840) break
    words.push(segment.trim())
  }
  return words.join(' ')
}
