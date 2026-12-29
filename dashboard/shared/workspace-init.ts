export type WorkspaceInitReason = 'missing_studio' | 'broken_manifest'

export type WorkspaceDirectorySummary = {
  folder: string
  missingFiles: string[]
  existingDirs: string[]
  imageCount: number
  markdownCount: number
  hasAgentsMd: boolean
  hasIndexMd: boolean
  hasLegacyDashboard: boolean
  hasProjectJson: boolean
  hasMetaJson: boolean
  hasCategoriesJson: boolean
}

export type WorkspaceInitPlannedFile = {
  path: string
  action: 'create' | 'update' | 'backup_and_update' | 'preserve'
  description: string
}

export type WorkspaceInitPlanPreview = {
  summary: string
  engineLabel: string
  title: string
  scanRoots: string[]
  referenceCount: number
  taskCount: number
  retainedCount: number
  categoryCount: number
  files: WorkspaceInitPlannedFile[]
  notes?: string[]
  planDigest: string
}

export type WorkspaceInitTaskResult = {
  repairToken?: string
  repairId?: string
  targetKey?: string
  folder: string
  preview: WorkspaceInitPlanPreview
}
