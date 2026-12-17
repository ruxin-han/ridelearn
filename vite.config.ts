import { defineConfig, loadEnv } from 'vite'
import uni from '@dcloudio/vite-plugin-uni'
import { wechatCatalog } from './scripts/wechat-catalog.mjs'

export default defineConfig(({ mode }) => {
  const catalog = process.env.UNI_PLATFORM === 'mp-weixin'
    ? wechatCatalog(loadEnv(mode, process.cwd()).VITE_KNOWLEDGE_API_BASE)
    : null
  return {
    plugins: [uni()],
    define: { __RIDELEARN_MP_CATALOG__: JSON.stringify(catalog) }
  }
})
