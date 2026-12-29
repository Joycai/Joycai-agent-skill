import { Images, ListFilter, Tags } from 'lucide-react'
import type {
  Artwork,
  AttachmentRef,
  Deletion,
  Engine,
  ImagePlan,
  ImportProposal,
  LocalEffort,
  Proposal,
  ReplaceProposal,
  RunKey,
} from '../../../shared/agent'
import type { Change, Sample } from '../../../shared/library'
import { live } from '../../sync'

export const ALLOWED_IMAGE_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
])

export const LOCAL_CLI_PREFS_KEY = 'framebase.localCliPrefs'
export const CUSTOM_MODEL_VALUE = '__custom__'

export type LocalCliPrefs = {
  models: Partial<Record<Engine, string>>
  efforts: Partial<Record<Engine, LocalEffort | ''>>
}

export function readLocalCliPrefs(): LocalCliPrefs {
  if (typeof window === 'undefined') return { models: {}, efforts: {} }
  try {
    const raw = JSON.parse(localStorage.getItem(LOCAL_CLI_PREFS_KEY) || '{}')
    return {
      models: typeof raw?.models === 'object' && raw.models ? raw.models : {},
      efforts:
        typeof raw?.efforts === 'object' && raw.efforts ? raw.efforts : {},
    }
  } catch {
    return { models: {}, efforts: {} }
  }
}

export type Turn = {
  taskId?: string
  taskRunning?: boolean
  runKey?: RunKey
  planTaskId?: string
  artwork?: Artwork
  proposal?: Proposal
  source?: string
  status?: string
  tokens?: number
  error?: boolean
  user: string
  text: string
  changes: Change[]
  deletions?: Deletion[]
  attachments?: AttachmentRef[]
  imagePlan?: ImagePlan
  imports?: ImportProposal[]
  replacements?: ReplaceProposal[]
  planRunning?: boolean
  rev: number
  result?: string
  previous: Map<string, Sample>
  urls?: Map<string, string | undefined>
  fingerprint?: string
  matches?: string[]
  descriptions?: string[]
}

export const toolLabels: Record<string, string> = {
  organize: '本机代理正在整理',
  generate: '本机代理正在生成图片',
  edit: '本机代理正在修改图片',
  list_samples: '查看样本',
  get_sample: '读取样本',
  list_categories: '查看分类',
  search_samples: '检索样本',
  inspect_images: '查看样本画面',
  summarize: '统计样本',
  select_samples: '筛选样本',
  propose_category: '整理分类',
  propose_subcategory: '整理二级分类',
  propose_note: '拟定备注',
  propose_decision: '整理采用状态',
  propose_generate_image: '拟定生图方案',
  propose_import_attachment: '拟定导入图片',
  propose_replace_sample: '拟定替换图片',
  propose_delete: '拟定删除样本',
}

export const visualPrompts = [
  {
    icon: Tags,
    label: '画面分类',
    prompt:
      '请按画面中的主体与场景为样本分组，提议简洁的分类，并说明判断依据。',
  },
  {
    icon: ListFilter,
    label: '筛选人物',
    prompt:
      '请筛选出画面中以人物为主体的样本，列出匹配的图片和理由，保留原有标注。',
  },
  {
    icon: Images,
    label: '同类择优',
    prompt:
      '请将主体与构图相似的图片分组，每组推荐一张主体清楚、构图完整的图片并提议采用。请说明依据，不改动其他图片。',
  },
]

export function rejectRun(key: RunKey) {
  return live('cancelRun', { key }).catch(() => null)
}
