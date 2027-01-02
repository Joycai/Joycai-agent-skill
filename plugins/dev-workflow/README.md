# dev-workflow

支持 Codex 与 Claude，共用同一套 skills。[安装与使用说明](../../README.md)。Codex 可在技能选择器中选择技能，或明确说“使用 `<skill-name>`”；本文 `/插件名:技能名` 示例用于 Claude Code。

## 1.2.0 开发流程

保留 `/dev-workflow:dev-workflow` 完整入口。五个阶段也可以单独调用，默认只完成指定阶段。

| Skill | 用途 |
| --- | --- |
| [`dev-workflow`](skills/dev-workflow/SKILL.md) | 完整流程，按进度恢复并在文档验证后按授权交付 |
| [`dev-plan`](skills/dev-plan/SKILL.md) | 规划需求、技术方案、UI 设计与分片计划 |
| [`dev-execute`](skills/dev-execute/SKILL.md) | 按计划实现、测试、提交并逐片审查 |
| [`dev-cleanup`](skills/dev-cleanup/SKILL.md) | 清理本次改动残留并验证行为 |
| [`dev-finish`](skills/dev-finish/SKILL.md) | 整体审查、验收、整理风险和 PR 摘要 |
| [`dev-doc-sync`](skills/dev-doc-sync/SKILL.md) | 依据最终实现同步文档并验证示例和链接 |

例如，在 Codex 中说“使用 dev-plan 规划批量导出，先不写代码”，确认方案后说“使用 dev-execute 继续该任务”。在 Claude Code 中可用 `/dev-workflow:dev-doc-sync` 单独同步当前分支的文档。

单独收尾发现代码问题时会列出待办。完整流程将问题交回执行阶段，修复后重新清理、验收和核对文档。

完整流程在设计、UI 稿（如有）和执行计划处确认。收尾完成整体验收，最后同步文档，再按授权推送或开 PR。新任务记录在 `.agent-tasks/<slug>/`，已有 `.claude/tasks/<slug>/` 任务原位恢复。详见[任务交接与权限](skills/dev-workflow/references/task.md)。
