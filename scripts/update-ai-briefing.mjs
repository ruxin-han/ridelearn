import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const output = resolve(root, 'src/data/ai-briefing.json')
const headers = { 'User-Agent': 'RideLearn/1.0 (weekly learning briefing)' }

async function fetchJson(url) {
  const response = await fetch(url, { headers })
  if (!response.ok) throw new Error(`${response.status} ${response.statusText}: ${url}`)
  return response.json()
}

function compact(text = '', max = 240) {
  const value = text.replace(/\s+/g, ' ').trim()
  return value.length > max ? `${value.slice(0, max - 1)}…` : value
}

const [paperRows, modelRows] = await Promise.all([
  fetchJson('https://huggingface.co/api/daily_papers?sort=publishedAt&limit=12'),
  fetchJson('https://huggingface.co/api/models?pipeline_tag=text-generation&sort=trendingScore&limit=10&full=true')
])

const papers = paperRows.slice(0, 6).map(({ paper }) => ({
  id: paper.id,
  title: paper.title,
  summary: compact(paper.ai_summary || paper.summary),
  publishedAt: paper.publishedAt,
  upvotes: paper.upvotes || 0,
  url: `https://huggingface.co/papers/${paper.id}`,
  codeUrl: paper.githubRepo || null
}))

const models = modelRows.slice(0, 6).map(model => ({
  id: model.id,
  updatedAt: model.lastModified,
  likes: model.likes || 0,
  downloads: model.downloads || 0,
  license: model.tags?.find(tag => tag.startsWith('license:'))?.replace('license:', '') || '待核实',
  url: `https://huggingface.co/${model.id}`
}))

const briefing = {
  updatedAt: new Date().toISOString(),
  sourceNote: '自动采集自 Hugging Face Daily Papers 与公开 Model Hub；热度只用于发现候选，课程讲解仍需核对论文、代码和模型卡。',
  papers,
  models,
  recommendations: [
    '本周只精读一篇论文：先看问题与实验，再看方法细节。',
    '试用模型前先核对许可证、显存需求、语言能力和真实场景成本。',
    '任何榜单结论都用自己的三到五条样例做一次最小验证。'
  ]
}

await mkdir(dirname(output), { recursive: true })
await writeFile(output, `${JSON.stringify(briefing, null, 2)}\n`, 'utf8')
console.log(`Updated ${output} with ${papers.length} papers and ${models.length} models.`)
