import type {
  Model,
  ModelCategory,
  Provider,
  ProviderRequest,
} from '../../../shared/providers'

export const authLabels = {
  keychain: 'macOS 钥匙串',
  env: '环境变量',
  none: '本机免鉴权',
}

export type SettingsView =
  | { page: 'list' }
  | { page: 'provider'; provider?: Provider }
  | {
      page: 'model'
      provider: Provider
      model?: Model
      initialCategory?: ModelCategory
    }
  | { page: 'probe'; provider: Provider; model: Model; vision?: boolean }
  | { page: 'delete'; provider: Provider; model?: Model }

export type SettingsSubmit = (request: ProviderRequest) => void

export function settingsHeading(view: SettingsView) {
  switch (view.page) {
    case 'list':
      return '供应商与模型'
    case 'provider':
      return view.provider ? '编辑渠道' : '添加渠道'
    case 'model': {
      const cat = view.model?.category ?? view.initialCategory ?? 'llm'
      if (view.model) return cat === 'image' ? '编辑生图模型' : '编辑 LLM 模型'
      return cat === 'image' ? '添加生图模型' : '添加 LLM 模型'
    }
    case 'probe':
      if (view.model.category === 'image') return '检测生图模型'
      return view.vision ? '检测视觉输入' : '检测模型'
    case 'delete':
      return view.model ? '删除模型' : '删除渠道'
  }
}
