/// <reference types="@dcloudio/types" />

interface ImportMetaEnv {
  readonly VITE_KNOWLEDGE_API_BASE?: string
  readonly VITE_WECHAT_CLOUD_ENV?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}

declare module '*.vue' {
  import type { DefineComponent } from 'vue'
  const component: DefineComponent<object, object, any>
  export default component
}
