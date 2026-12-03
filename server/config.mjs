import { resolve } from 'node:path'

export const config = {
  dbPath: resolve(process.env.KNOWLEDGE_DB_PATH || 'server/data/knowledge.sqlite'),
  port: Number(process.env.KNOWLEDGE_PORT || 8787),
  allowedOrigins: (process.env.KNOWLEDGE_ALLOWED_ORIGINS || 'http://localhost:5173,http://127.0.0.1:5173')
    .split(',').map(value => value.trim()).filter(Boolean),
  adminToken: process.env.KNOWLEDGE_ADMIN_TOKEN || '',
  contactEmail: process.env.KNOWLEDGE_CONTACT_EMAIL || '',
  autoRefresh: process.env.KNOWLEDGE_AUTO_REFRESH === 'true',
  refreshHours: Math.max(1, Number(process.env.KNOWLEDGE_REFRESH_HOURS || 168)),
  userAgent: `RideLearn-Knowledge/1.0${process.env.KNOWLEDGE_CONTACT_EMAIL ? ` (mailto:${process.env.KNOWLEDGE_CONTACT_EMAIL})` : ''}`
}
