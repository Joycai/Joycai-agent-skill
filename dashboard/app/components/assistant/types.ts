import { Images, ListFilter, Tags } from 'lucide-react'
import {
  engineEfforts,
  type Artwork,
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
    const models: Partial<Record<Engine, string>> = {}
    const efforts: Partial<Record<Engine, LocalEffort | ''>> = {}
    for (const eng of ['codex', 'agy'] as Engine[]) {
      const m = raw?.models?.[eng]
      if (typeof m === 'string') models[eng] = m
      const ef = raw?.efforts?.[eng]
      if (
        typeof ef === 'string' &&
        (ef === '' || engineEfforts[eng].includes(ef as LocalEffort))
      )
        efforts[eng] = ef as LocalEffort | ''
    }
    return { models, efforts }
  } catch {
    return { models: {}, efforts: {} }
  }
}

export type Turn = {
  id?: string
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

export { toolLabels } from '../../../shared/agent'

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
