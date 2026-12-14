import fs from "node:fs"
import path from "node:path"
import type {
  LocalPlanItem,
  PlanRelatedTask,
  PlanScope,
  PlanStatus,
  SavePlanInput,
} from "./types.js"

export const PLAN_DIR_NAME = "teambitionPlan"

const VALID_PLAN_STATUSES = new Set<PlanStatus>([
  "draft",
  "pending_review",
  "approved",
  "in_progress",
  "pending_acceptance",
  "rejected",
])

/**
 * 校验本地项目路径合法性，并返回规范化后的项目根目录与 teambitionPlan 目录路径
 * @param projectPath - 本地项目绝对路径
 * @returns 项目根目录与 teambitionPlan 子目录路径
 */
function resolveProjectAndPlanDir(projectPath: string): {
  projectRoot: string
  planDir: string
} {
  const trimmed = projectPath.trim()
  if (!trimmed || !path.isAbsolute(trimmed)) {
    throw new Error(`项目路径必须为有效的绝对路径，收到: "${projectPath}"`)
  }
  const projectRoot = path.resolve(trimmed)
  if (!fs.existsSync(projectRoot) || !fs.statSync(projectRoot).isDirectory()) {
    throw new Error(`目标项目目录不存在或不是文件夹: ${projectRoot}`)
  }
  return {
    projectRoot,
    planDir: path.join(projectRoot, PLAN_DIR_NAME),
  }
}

/**
 * 路径边界安全校验，防止对 teambitionPlan/ 目录外的文件执行读写或删除
 * @param planDir - teambitionPlan 目录绝对路径
 * @param targetFile - 待操作文件绝对路径
 */
function ensureInsidePlanDir(planDir: string, targetFile: string): void {
  const resolvedPlanDir = path.resolve(planDir)
  const resolvedTarget = path.resolve(targetFile)
  if (!resolvedTarget.startsWith(`${resolvedPlanDir}${path.sep}`)) {
    throw new Error(`安全校验失败：目标路径 ${resolvedTarget} 不在 ${resolvedPlanDir} 内`)
  }
}

/**
 * 将任务标题清洗为跨平台安全的短文件名片段
 * @param title - 原始任务标题
 * @returns 清洗后的安全文件名片段（最长 40 字符）
 */
function sanitizeTitleForFilename(title: string): string {
  const cleaned = title
    .replace(/[/\\:*?"<>|\r\n\t]+/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
  if (!cleaned) return "task"
  return Array.from(cleaned).slice(0, 40).join("")
}

/**
 * 转义 YAML 双引号字符串内的特殊字符
 * @param value - 原始字符串
 * @returns 转义后的字符串
 */
function escapeYamlString(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r?\n/g, " ")
}

/**
 * 反转义 YAML 双引号标量值
 * @param rawValue - 原始标量文本
 * @returns 解码后的字符串
 */
function unquoteYamlValue(rawValue: string): string {
  const trimmed = rawValue.trim()
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replace(/\\(["\\])/g, "$1")
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}

/**
 * 规范化合并计划的任务 ID 列表（必含主 taskId 且去重）
 * @param primaryTaskId - 主任务 ID
 * @param taskIds - 可选关联任务 ID 列表
 * @returns 去重后的任务 ID 数组
 */
function normalizeTaskIds(primaryTaskId: string, taskIds?: string[]): string[] {
  const set = new Set<string>()
  const cleanPrimary = primaryTaskId.trim()
  if (cleanPrimary) set.add(cleanPrimary)
  if (Array.isArray(taskIds)) {
    for (const id of taskIds) {
      const clean = typeof id === "string" ? id.trim() : ""
      if (clean) set.add(clean)
    }
  }
  return Array.from(set)
}

/**
 * 解析逗号分隔的 taskIds 字符串
 */
function parseTaskIdsString(primaryTaskId: string, raw?: string): string[] {
  if (!raw || !raw.trim()) return normalizeTaskIds(primaryTaskId)
  return normalizeTaskIds(
    primaryTaskId,
    raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  )
}

/**
 * 解析 Frontmatter 中的 relatedTasksJson 数组
 */
function parseRelatedTasksJson(raw?: string): PlanRelatedTask[] {
  if (!raw || !raw.trim()) return []
  try {
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (item): item is PlanRelatedTask =>
        Boolean(item) &&
        typeof item === "object" &&
        typeof (item as PlanRelatedTask).taskId === "string" &&
        typeof (item as PlanRelatedTask).title === "string",
    )
  } catch {
    return []
  }
}

/**
 * 解析 Markdown 文件顶部的 YAML Frontmatter
 * @param content - 文件全文内容
 * @returns 元数据键值对与正文 Markdown
 */
function parseFrontmatter(content: string): {
  meta: Record<string, string>
  body: string
  hasFrontmatter: boolean
} {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/)
  if (!match) {
    return { meta: {}, body: content, hasFrontmatter: false }
  }
  const meta: Record<string, string> = {}
  for (const line of match[1].split(/\r?\n/)) {
    const idx = line.indexOf(":")
    if (idx <= 0) continue
    const key = line.slice(0, idx).trim()
    const value = unquoteYamlValue(line.slice(idx + 1))
    meta[key] = value
  }
  return { meta, body: match[2], hasFrontmatter: true }
}

/**
 * 根据元数据字典序列化 YAML Frontmatter
 * @param item - 计划元数据
 * @returns 标准 YAML Frontmatter 块
 */
function serializeFrontmatter(item: Omit<LocalPlanItem, "fileName" | "filePath">): string {
  const taskIds = normalizeTaskIds(item.taskId, item.taskIds)
  const relatedTasks = Array.isArray(item.relatedTasks) ? item.relatedTasks : []
  const lines = [
    "---",
    `taskId: "${escapeYamlString(item.taskId)}"`,
    ...(taskIds.length > 1 ? [`taskIds: "${escapeYamlString(taskIds.join(","))}"`] : []),
    ...(relatedTasks.length > 0
      ? [`relatedTasksJson: "${escapeYamlString(JSON.stringify(relatedTasks))}"`]
      : []),
    `projectId: "${escapeYamlString(item.projectId)}"`,
    `projectName: "${escapeYamlString(item.projectName)}"`,
    `title: "${escapeYamlString(item.title)}"`,
    `taskUrl: "${escapeYamlString(item.taskUrl)}"`,
    `tbStatusId: "${escapeYamlString(item.tbStatusId)}"`,
    `tbStatusName: "${escapeYamlString(item.tbStatusName)}"`,
    `priority: "${escapeYamlString(item.priority)}"`,
    `executor: "${escapeYamlString(item.executor)}"`,
    `planStatus: "${escapeYamlString(item.planStatus)}"`,
    `scope: "${escapeYamlString(item.scope || "single")}"`,
    `companionProjectPath: "${escapeYamlString(item.companionProjectPath || "")}"`,
    ...(item.autoExecute ? ['autoExecute: "true"'] : []),
    `createdAt: "${escapeYamlString(item.createdAt)}"`,
    `updatedAt: "${escapeYamlString(item.updatedAt)}"`,
    "---",
  ]
  return lines.join("\n")
}

/**
 * 多项目本地 teambitionPlan/ 目录文件管理器
 */
export class PlanStore {
  /**
   * 扫描指定本地项目 teambitionPlan/ 目录下的全部计划文件
   * @param projectPath - 本地项目绝对路径
   * @returns 计划条目列表及已存在的 taskId 列表
   */
  public listPlans(projectPath: string): {
    projectPath: string
    planDir: string
    plans: LocalPlanItem[]
    existingTaskIds: string[]
  } {
    const { projectRoot, planDir } = resolveProjectAndPlanDir(projectPath)
    if (!fs.existsSync(planDir)) {
      return {
        projectPath: projectRoot,
        planDir,
        plans: [],
        existingTaskIds: [],
      }
    }

    const entries = fs.readdirSync(planDir, { withFileTypes: true })
    const plans: LocalPlanItem[] = []

    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".md")) continue
      const filePath = path.join(planDir, entry.name)
      ensureInsidePlanDir(planDir, filePath)
      try {
        const content = fs.readFileSync(filePath, "utf8")
        const { meta, hasFrontmatter } = parseFrontmatter(content)
        const taskId =
          meta.taskId || entry.name.match(/^([0-9a-fA-F]{24})/)?.[1] || entry.name.replace(/\.md$/, "")
        const rawStatus = meta.planStatus as PlanStatus
        const planStatus: PlanStatus = VALID_PLAN_STATUSES.has(rawStatus)
          ? rawStatus
          : "pending_review"
        const scope: PlanScope = meta.scope === "dual" ? "dual" : "single"
        const taskIds = parseTaskIdsString(taskId, meta.taskIds)
        const relatedTasks = parseRelatedTasksJson(meta.relatedTasksJson)
        const stat = fs.statSync(filePath)
        plans.push({
          taskId,
          taskIds,
          relatedTasks,
          projectId: meta.projectId || "",
          projectName: meta.projectName || "",
          title: meta.title || (hasFrontmatter ? entry.name : entry.name.replace(/\.md$/, "")),
          taskUrl: meta.taskUrl || `https://www.teambition.com/task/${taskId}`,
          tbStatusId: meta.tbStatusId || "",
          tbStatusName: meta.tbStatusName || "",
          priority: meta.priority || "普通",
          executor: meta.executor || "未指派",
          planStatus,
          scope,
          companionProjectPath: meta.companionProjectPath || "",
          autoExecute: meta.autoExecute === "true",
          createdAt: meta.createdAt || stat.birthtime.toISOString(),
          updatedAt: meta.updatedAt || stat.mtime.toISOString(),
          fileName: entry.name,
          filePath,
        })
      } catch (err) {
        console.error(`[teambition-plan-hub] 读取计划文件失败 (${filePath}):`, err)
      }
    }

    plans.sort((a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0))
    const existingTaskIds = Array.from(
      new Set(plans.flatMap((p) => (p.taskIds && p.taskIds.length > 0 ? p.taskIds : [p.taskId]))),
    )
    return {
      projectPath: projectRoot,
      planDir,
      plans,
      existingTaskIds,
    }
  }

  /**
   * 按 taskId 定位并读取单条本地计划的元数据与 Markdown 正文
   * @param projectPath - 本地项目绝对路径
   * @param taskId - Teambition 任务 ID
   * @returns 计划条目及正文内容
   */
  public readPlan(projectPath: string, taskId: string): { plan: LocalPlanItem; content: string; body: string } {
    const { plans } = this.listPlans(projectPath)
    const target = plans.find((p) => p.taskId === taskId || (p.taskIds || []).includes(taskId))
    if (!target) {
      throw new Error(`在项目 ${projectPath} 的 ${PLAN_DIR_NAME}/ 目录中未找到任务 ${taskId} 的计划文件`)
    }
    const content = fs.readFileSync(target.filePath, "utf8")
    const { body } = parseFrontmatter(content)
    return { plan: target, content, body }
  }

  /**
   * 在指定本地项目的 teambitionPlan/ 目录下创建或更新任务计划文件
   * @param input - 计划元数据与正文内容
   * @returns 保存后的计划条目信息（合并保存时附带被清理的冗余草稿文件名）
   */
  public savePlan(input: SavePlanInput): LocalPlanItem & { supersededFiles?: string[] } {
    const { planDir } = resolveProjectAndPlanDir(input.projectPath)
    fs.mkdirSync(planDir, { recursive: true })

    const now = new Date().toISOString()
    const currentPlans = this.listPlans(input.projectPath).plans
    const taskIds = normalizeTaskIds(input.taskId, input.taskIds)
    const existing =
      currentPlans.find((p) => p.taskId === input.taskId) ||
      currentPlans.find((p) => (p.taskIds || []).some((id) => taskIds.includes(id)))

    const safeTitle = sanitizeTitleForFilename(input.title)
    const isUpgradingDraftToMerged =
      Boolean(existing) &&
      existing!.planStatus === "draft" &&
      (existing!.taskIds?.length || 1) === 1 &&
      taskIds.length > 1
    const fileName =
      !isUpgradingDraftToMerged && existing?.fileName
        ? existing.fileName
        : `${input.taskId}-${safeTitle}.md`
    const filePath = path.join(planDir, fileName)
    ensureInsidePlanDir(planDir, filePath)

    const planStatus: PlanStatus =
      input.planStatus && VALID_PLAN_STATUSES.has(input.planStatus)
        ? input.planStatus
        : existing?.planStatus || "pending_review"
    const scope: PlanScope =
      input.scope === "dual" || input.scope === "single"
        ? input.scope
        : existing?.scope || "single"
    const companionProjectPath =
      input.companionProjectPath !== undefined
        ? input.companionProjectPath.trim()
        : existing?.companionProjectPath || ""
    const relatedTasks =
      input.relatedTasks !== undefined ? input.relatedTasks : existing?.relatedTasks || []
    const autoExecute =
      input.autoExecute !== undefined ? Boolean(input.autoExecute) : Boolean(existing?.autoExecute)

    const metaItem: Omit<LocalPlanItem, "fileName" | "filePath"> = {
      taskId: input.taskId,
      taskIds,
      relatedTasks,
      projectId: input.projectId,
      projectName: input.projectName,
      title: input.title,
      taskUrl: `https://www.teambition.com/task/${input.taskId}`,
      tbStatusId: input.tbStatusId,
      tbStatusName: input.tbStatusName,
      priority: input.priority || "普通",
      executor: input.executor || "未指派",
      planStatus,
      scope,
      companionProjectPath,
      autoExecute,
      createdAt: existing?.createdAt || now,
      updatedAt: now,
    }

    const cleanBody = input.bodyMarkdown.replace(/^\s+/, "")
    const fullContent = `${serializeFrontmatter(metaItem)}\n\n${cleanBody.endsWith("\n") ? cleanBody : `${cleanBody}\n`}`
    fs.writeFileSync(filePath, fullContent, "utf8")

    const supersededFiles: string[] = []
    if (isUpgradingDraftToMerged && existing && existing.filePath !== filePath && fs.existsSync(existing.filePath)) {
      ensureInsidePlanDir(planDir, existing.filePath)
      fs.unlinkSync(existing.filePath)
      supersededFiles.push(existing.fileName)
    }

    // 合并计划保存时，安全清理已被完全吸收的同目录 draft 草稿文件
    if (taskIds.length > 1) {
      const mergedSet = new Set(taskIds)
      for (const other of currentPlans) {
        if (other.filePath === filePath || other.planStatus !== "draft") continue
        if (!fs.existsSync(other.filePath)) continue
        const otherIds = other.taskIds && other.taskIds.length > 0 ? other.taskIds : [other.taskId]
        if (otherIds.every((id) => mergedSet.has(id))) {
          ensureInsidePlanDir(planDir, other.filePath)
          fs.unlinkSync(other.filePath)
          supersededFiles.push(other.fileName)
        }
      }
    }

    return {
      ...metaItem,
      fileName,
      filePath,
      ...(supersededFiles.length > 0 ? { supersededFiles } : {}),
    }
  }

  /**
   * 更新指定计划文件的 planStatus（保留用户手动修改过的正文内容，可选追加执行摘要）
   * @param projectPath - 本地项目绝对路径
   * @param taskId - 任务 ID
   * @param planStatus - 目标计划状态
   * @param executionSummary - 可选的执行与验证摘要
   * @returns 更新后的计划条目
   */
  public setPlanStatus(
    projectPath: string,
    taskId: string,
    planStatus: PlanStatus,
    executionSummary?: string,
  ): LocalPlanItem {
    if (!VALID_PLAN_STATUSES.has(planStatus)) {
      throw new Error(`非法的计划状态: ${planStatus}`)
    }
    const { planDir } = resolveProjectAndPlanDir(projectPath)
    const { plan, body } = this.readPlan(projectPath, taskId)
    ensureInsidePlanDir(planDir, plan.filePath)

    const now = new Date().toISOString()
    const nextMeta: Omit<LocalPlanItem, "fileName" | "filePath"> = {
      taskId: plan.taskId,
      taskIds: normalizeTaskIds(plan.taskId, plan.taskIds),
      relatedTasks: plan.relatedTasks || [],
      projectId: plan.projectId,
      projectName: plan.projectName,
      title: plan.title,
      taskUrl: plan.taskUrl,
      tbStatusId: plan.tbStatusId,
      tbStatusName: plan.tbStatusName,
      priority: plan.priority,
      executor: plan.executor,
      planStatus,
      scope: plan.scope || "single",
      companionProjectPath: plan.companionProjectPath || "",
      autoExecute: Boolean(plan.autoExecute),
      createdAt: plan.createdAt,
      updatedAt: now,
    }

    let nextBody = body.trimEnd()
    if (executionSummary && executionSummary.trim()) {
      const sectionHeader = "## 执行记录与变更摘要"
      const summaryBlock = `${sectionHeader}\n\n- **更新时间**：${now}\n\n${executionSummary.trim()}`
      const existingIdx = nextBody.indexOf(sectionHeader)
      if (existingIdx >= 0) {
        nextBody = `${nextBody.slice(0, existingIdx).trimEnd()}\n\n${summaryBlock}`
      } else {
        nextBody = `${nextBody}\n\n${summaryBlock}`
      }
    }

    const fullContent = `${serializeFrontmatter(nextMeta)}\n\n${nextBody}\n`
    fs.writeFileSync(plan.filePath, fullContent, "utf8")

    return {
      ...nextMeta,
      fileName: plan.fileName,
      filePath: plan.filePath,
    }
  }

  /**
   * 安全删除指定任务在目标项目 teambitionPlan/ 目录中的计划文件
   * @param projectPath - 本地项目绝对路径
   * @param taskId - 任务 ID
   * @returns 已删除的文件路径与文件名
   */
  public deletePlan(projectPath: string, taskId: string): { deleted: boolean; filePath: string; fileName: string } {
    const { planDir } = resolveProjectAndPlanDir(projectPath)
    const { plan } = this.readPlan(projectPath, taskId)
    ensureInsidePlanDir(planDir, plan.filePath)
    fs.unlinkSync(plan.filePath)
    return {
      deleted: true,
      filePath: plan.filePath,
      fileName: plan.fileName,
    }
  }

  /**
   * 检测目标项目 .gitignore 是否已忽略 /teambitionPlan/，若未忽略则按需追加
   * @param projectPath - 本地项目绝对路径
   * @param write - 为 true 时自动追加，为 false 时仅检测
   * @returns 检测或修改结果
   */
  public ensurePlanGitignore(
    projectPath: string,
    write: boolean,
  ): { hasIgnoreRule: boolean; updated: boolean; gitignorePath: string } {
    const { projectRoot } = resolveProjectAndPlanDir(projectPath)
    const gitignorePath = path.join(projectRoot, ".gitignore")
    const existing = fs.existsSync(gitignorePath) ? fs.readFileSync(gitignorePath, "utf8") : ""
    const lines = existing.split(/\r?\n/).map((line) => line.trim())
    const hasRule = lines.some(
      (line) =>
        line === `/${PLAN_DIR_NAME}/` ||
        line === `${PLAN_DIR_NAME}/` ||
        line === `/${PLAN_DIR_NAME}` ||
        line === PLAN_DIR_NAME,
    )

    if (hasRule || !write) {
      return { hasIgnoreRule: hasRule, updated: false, gitignorePath }
    }

    const prefix = existing && !existing.endsWith("\n") ? "\n" : ""
    const block = `${prefix}\n# Teambition 本地任务计划目录\n/${PLAN_DIR_NAME}/\n`
    fs.writeFileSync(gitignorePath, `${existing}${block}`, "utf8")
    return { hasIgnoreRule: true, updated: true, gitignorePath }
  }
}
