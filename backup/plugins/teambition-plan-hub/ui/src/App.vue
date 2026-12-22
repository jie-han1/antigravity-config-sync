<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue"
import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps"
import { z } from "zod"

/** 本地项目配置项 */
interface LocalProjectItem {
  id: string
  name: string
  path: string
  exists?: boolean
}

/** 脱敏配置结构 */
interface MaskedSettings {
  hasToken: boolean
  tokenPreview: string
  teambitionEndpoint: string
  localProjects: LocalProjectItem[]
  projectBindings: Record<string, string>
  defaultPageSize: number
  defaultStatusNames: string[]
}

/** Teambition 项目 */
interface TbProject {
  id: string
  name: string
  description: string
  uniqueIdPrefix: string
}

/** Teambition 工作流状态 */
interface TbStatus {
  id: string
  name: string
  kind: string
  taskflowId: string
  taskflowName?: string
}

/** Teambition 任务 */
interface TbTask {
  id: string
  uniqueId?: number
  content: string
  note: string
  projectId: string
  projectName?: string
  tfsId: string
  tfsName?: string
  sfcName?: string
  priority: number
  priorityName?: string
  executorName?: string
  creatorName?: string
  involveMemberNames?: string[]
  tagNames?: string[]
  isDone: boolean
  created: string
  updated?: string
  dueDate?: string | null
  taskUrl: string
  platformName?: string
  platformScope?: "single" | "dual"
  hasLocalPlan?: boolean
  localPlanStatus?: PlanStatus
  localPlanPath?: string
}

/** 计划状态 */
type PlanStatus =
  | "draft"
  | "pending_review"
  | "approved"
  | "in_progress"
  | "pending_acceptance"
  | "rejected"

/** 任务图片、附件或关联链接条目 */
interface TaskAttachmentItem {
  id: string
  name: string
  url: string
  kind: "image" | "file" | "link"
  source: "note" | "comment" | "objectlink" | "customfield"
  size?: number
  mimeType?: string
}

/** 任务评论条目 */
interface TaskCommentItem {
  id: string
  author: string
  content: string
  createdAt: string
  attachments: TaskAttachmentItem[]
}

/** 合并计划中关联的单条 Teambition 任务摘要 */
interface PlanRelatedTask {
  taskId: string
  uniqueId?: number
  title: string
  taskUrl: string
  tbStatusId?: string
  tbStatusName?: string
  priority?: string
  executor?: string
}

/** 本地计划条目 */
interface LocalPlanItem {
  taskId: string
  taskIds?: string[]
  relatedTasks?: PlanRelatedTask[]
  projectId: string
  projectName: string
  title: string
  taskUrl: string
  tbStatusId: string
  tbStatusName: string
  priority: string
  executor: string
  planStatus: PlanStatus
  scope?: "single" | "dual"
  companionProjectPath?: string
  autoExecute?: boolean
  createdAt: string
  updatedAt: string
  fileName: string
  filePath: string
}

/** 悬浮轻提示条目（类 Element UI el-message） */
interface ToastMessage {
  id: number
  type: "info" | "success" | "warning" | "error"
  text: string
}

/** MCP App 宿主实例 */
const mcpApp = new App({ name: "Teambition 计划联动", version: "1.0.0" }, {})

// 宿主能力与全局状态
const activeTab = ref<"tasks" | "plans" | "settings">("tasks")
const canSendMessage = ref(false)
const toastMessages = ref<ToastMessage[]>([])
let toastSeq = 0
const toastTimers = new Map<number, ReturnType<typeof setTimeout>>()
const MAX_TOAST_COUNT = 5
const DEFAULT_TOAST_DURATION = 3000
const busy = ref(false)

// 配置与本地项目状态
const settings = ref<MaskedSettings>({
  hasToken: false,
  tokenPreview: "",
  teambitionEndpoint: "https://open.teambition.com/api/mcp/v2",
  localProjects: [],
  projectBindings: {},
  defaultPageSize: 10,
  defaultStatusNames: [],
})
const selectedLocalProjectPath = ref("")
const connectionInfo = ref<{ ok: boolean; userName?: string; toolCount?: number; error?: string }>({
  ok: false,
})

// Tab 1：Teambition 项目与任务筛选状态
const projectSearchKeyword = ref("")
const tbProjects = ref<TbProject[]>([])
const selectedTbProjectId = ref("")
const tbStatuses = ref<TbStatus[]>([])
const selectedStatusId = ref("")
const taskKeyword = ref("")
const assignedToMe = ref(true)
const includeUnassigned = ref(true)
const hideExisting = ref(true)
const currentPage = ref(1)
const pageSize = ref(10)
const totalMatched = ref(0)
const hasMoreTasks = ref(false)
const tasks = ref<TbTask[]>([])
const selectedTaskIds = ref<string[]>([])
const quickActionBar = ref<{ label: string; command: string; showGoPlans?: boolean } | null>(null)

// 批量修改选中任务状态弹窗
const batchStatusModalOpen = ref(false)
const batchTargetStatusId = ref("")
const batchUpdateNote = ref("")

// 任务详情弹窗状态
const detailModal = ref<{
  task: TbTask
  subtasks: TbTask[]
  attachments: TaskAttachmentItem[]
  comments: TaskCommentItem[]
  imageDataUrls: Record<string, string>
  imageErrors: Record<string, string>
  imageLoading: Record<string, boolean>
  loading: boolean
  quickStatusId: string
} | null>(null)

// 图片放大灯箱
const lightboxImage = ref<{ name: string; url: string; dataUrl: string } | null>(null)

// 生成计划配置弹窗状态（单项目 / 双端 + 多任务分组策略 + 目标本地目录 + 可选参考目录 + 补充内容 + 派发方式）
const planModal = ref<{
  open: boolean
  mode: "single" | "dual"
  scopeAutoHint: string
  groupingMode: "auto" | "merge" | "separate"
  mergedTitle: string
  targetDir: string
  companionDir: string
  extraNote: string
  autoExecute: boolean
  dispatchMode: "current" | "new" | "draft_only"
} | null>(null)

// Tab 2：本地计划管理状态
const planStatusFilter = ref<"all" | PlanStatus>("all")
const localPlans = ref<LocalPlanItem[]>([])
const hasGitignoreRule = ref(true)
const localProjectDirMissing = ref(false)
const selectedPlanTaskIds = ref<string[]>([])
const previewModal = ref<{ title: string; content: string } | null>(null)

// 人工验收改状态面板（按 taskId 展开）
const acceptingTaskId = ref<string | null>(null)
const acceptSelectedTaskIds = ref<string[]>([])
const availableStatuses = ref<TbStatus[]>([])
const acceptTargetStatusId = ref("")
const acceptUpdateNote = ref("")
const acceptAddComment = ref("")
const acceptRemoveLocalPlan = ref(true)
const loadingStatuses = ref(false)

// Tab 3：设置表单状态
const tokenInput = ref("")
const newProjName = ref("")
const newProjPath = ref("")
const editingProjectId = ref<string | null>(null)
const editingProjName = ref("")
const editingProjPath = ref("")
const testingConn = ref(false)

/** 计划状态中文标签映射 */
const PLAN_STATUS_LABELS: Record<PlanStatus, string> = {
  draft: "待 AI 细化",
  pending_review: "待审查",
  approved: "已批准",
  in_progress: "执行中",
  pending_acceptance: "待人工验收",
  rejected: "已打回",
}

/** 当前选中的 Teambition 项目对象 */
const selectedTbProject = computed(
  () => tbProjects.value.find((p) => p.id === selectedTbProjectId.value) || null,
)

/** 按状态筛选后的本地计划列表 */
const filteredPlans = computed(() => {
  if (planStatusFilter.value === "all") return localPlans.value
  return localPlans.value.filter((p) => p.planStatus === planStatusFilter.value)
})

/**
 * 调用服务端工具并解包 structuredContent
 * @param name - MCP 工具名
 * @param args - 请求参数
 * @returns structuredContent 对象
 */
async function callTool<T = Record<string, unknown>>(
  name: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  // 剥离 Vue 3 响应式 Proxy，确保 postMessage 结构化克隆不会报错
  const plainArgs = JSON.parse(JSON.stringify(args || {})) as Record<string, unknown>
  const res = await mcpApp.callServerTool({ name, arguments: plainArgs })
  if (res.isError) {
    const errText =
      res.content?.find((c) => c.type === "text")?.text ||
      (res.structuredContent as { error?: string } | undefined)?.error ||
      `工具 ${name} 调用失败`
    throw new Error(String(errText))
  }
  if (res.structuredContent && typeof res.structuredContent === "object") {
    return res.structuredContent as T
  }
  const rawText = res.content?.find((c) => c.type === "text")?.text
  if (typeof rawText === "string" && rawText.trim().startsWith("{")) {
    return JSON.parse(rawText) as T
  }
  return {} as T
}

/**
 * 关闭指定悬浮提示
 */
function dismissToast(id: number): void {
  const timer = toastTimers.get(id)
  if (timer) {
    clearTimeout(timer)
    toastTimers.delete(id)
  }
  toastMessages.value = toastMessages.value.filter((item) => item.id !== id)
}

/**
 * 鼠标悬停时暂停自动关闭倒计时
 */
function pauseToastTimer(id: number): void {
  const timer = toastTimers.get(id)
  if (timer) {
    clearTimeout(timer)
    toastTimers.delete(id)
  }
}

/**
 * 鼠标移出后恢复自动关闭倒计时
 */
function resumeToastTimer(id: number, duration = DEFAULT_TOAST_DURATION): void {
  if (!toastMessages.value.some((item) => item.id === id)) return
  pauseToastTimer(id)
  toastTimers.set(
    id,
    setTimeout(() => {
      dismissToast(id)
    }, duration),
  )
}

/**
 * 弹出类 Element UI el-message 悬浮轻提示（不改变页面结构，默认 3 秒自动消失）
 */
function setNotice(
  type: "info" | "success" | "warning" | "error",
  text: string,
  duration = DEFAULT_TOAST_DURATION,
): void {
  const id = ++toastSeq
  while (toastMessages.value.length >= MAX_TOAST_COUNT) {
    const oldest = toastMessages.value[0]
    if (!oldest) break
    dismissToast(oldest.id)
  }
  toastMessages.value.push({ id, type, text })
  if (duration > 0) {
    toastTimers.set(
      id,
      setTimeout(() => {
        dismissToast(id)
      }, duration),
    )
  }
}

/**
 * 加载设置与连通性状态
 */
async function loadSettingsAndInit(preferredTbId?: string, preferredPath?: string): Promise<void> {
  const res = await callTool<{ settings: MaskedSettings }>("app_get_settings")
  settings.value = res.settings
  pageSize.value = res.settings.defaultPageSize || 10

  if (preferredPath) {
    selectedLocalProjectPath.value = preferredPath
  } else if (
    !selectedLocalProjectPath.value ||
    !res.settings.localProjects.some((p) => p.path === selectedLocalProjectPath.value)
  ) {
    selectedLocalProjectPath.value =
      res.settings.localProjects.find((p) => p.exists !== false)?.path ||
      res.settings.localProjects[0]?.path ||
      ""
  }

  if (res.settings.hasToken) {
    await testConnectionQuiet()
    await loadTbProjects(preferredTbId)
  }
  if (selectedLocalProjectPath.value) {
    await loadLocalPlans()
  }
}

/**
 * 静默检测 Teambition 连通性
 */
async function testConnectionQuiet(): Promise<void> {
  try {
    const res = await callTool<{
      connection: { ok: boolean; user?: { name: string }; toolCount?: number; error?: string }
    }>("app_test_connection")
    connectionInfo.value = {
      ok: res.connection.ok,
      userName: res.connection.user?.name,
      toolCount: res.connection.toolCount,
      error: res.connection.error,
    }
  } catch (err) {
    connectionInfo.value = {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

/**
 * 加载 Teambition 项目列表
 */
async function loadTbProjects(preferredTbId?: string): Promise<void> {
  if (!settings.value.hasToken) return
  try {
    const res = await callTool<{ projects: TbProject[] }>("app_list_tb_projects", {
      keyword: projectSearchKeyword.value.trim() || undefined,
      myOnly: true,
      pageSize: 50,
    })
    tbProjects.value = res.projects || []
    if (preferredTbId && tbProjects.value.some((p) => p.id === preferredTbId)) {
      selectedTbProjectId.value = preferredTbId
    } else if (
      !selectedTbProjectId.value ||
      !tbProjects.value.some((p) => p.id === selectedTbProjectId.value)
    ) {
      selectedTbProjectId.value = tbProjects.value[0]?.id || ""
    }
    if (selectedTbProjectId.value) {
      await onTbProjectChanged()
    }
  } catch (err) {
    setNotice("error", err instanceof Error ? err.message : String(err))
  }
}

/**
 * 切换 Teambition 项目时自动同步绑定的本地项目、加载状态并拉取第 1 页任务
 */
async function onTbProjectChanged(): Promise<void> {
  if (!selectedTbProjectId.value) return
  const boundLocalPath = settings.value.projectBindings[selectedTbProjectId.value]
  if (boundLocalPath) {
    selectedLocalProjectPath.value = boundLocalPath
  }
  selectedStatusId.value = ""
  selectedTaskIds.value = []
  batchTargetStatusId.value = ""
  currentPage.value = 1

  try {
    const statusRes = await callTool<{ statuses: TbStatus[] }>("app_list_tb_statuses", {
      projectId: selectedTbProjectId.value,
    })
    tbStatuses.value = statusRes.statuses || []
    selectedStatusId.value = tbStatuses.value[0]?.id || ""
    const preferred =
      tbStatuses.value.find((s) => s.name.includes("修改") || s.name.includes("完成")) ||
      tbStatuses.value[0]
    batchTargetStatusId.value = preferred?.id || ""
  } catch (err) {
    tbStatuses.value = []
    selectedStatusId.value = ""
    setNotice("warning", `读取工作流状态失败: ${err instanceof Error ? err.message : String(err)}`)
  }
  await queryTasks(1)
}

/**
 * 查询 Teambition 任务列表
 */
async function queryTasks(targetPage: number = currentPage.value): Promise<void> {
  if (!selectedTbProjectId.value) return
  busy.value = true
  try {
    currentPage.value = Math.max(1, targetPage)
    const activeStatus = tbStatuses.value.find((s) => s.id === selectedStatusId.value)
    const unfinishedFlag = activeStatus?.kind === "end" ? false : true
    const res = await callTool<{
      tasks: TbTask[]
      totalMatched: number
      page: number
      hasMore: boolean
    }>("app_query_tb_tasks", {
      projectId: selectedTbProjectId.value,
      localProjectPath: selectedLocalProjectPath.value || undefined,
      statusIds: selectedStatusId.value ? [selectedStatusId.value] : [],
      keyword: taskKeyword.value.trim() || undefined,
      unfinished: unfinishedFlag,
      assignedToMe: assignedToMe.value,
      unassigned: includeUnassigned.value,
      hideExisting: hideExisting.value,
      page: currentPage.value,
      pageSize: pageSize.value,
    })
    tasks.value = res.tasks || []
    totalMatched.value = res.totalMatched || 0
    hasMoreTasks.value = Boolean(res.hasMore)
    selectedTaskIds.value = []
  } catch (err) {
    setNotice("error", err instanceof Error ? err.message : String(err))
  } finally {
    busy.value = false
  }
}

/**
 * 切换工作流状态单选芯片（保持必选其一）
 */
function selectStatusFilter(statusId: string): void {
  if (selectedStatusId.value === statusId) return
  selectedStatusId.value = statusId
  queryTasks(1)
}

/**
 * 切换选中任务
 */
function toggleTaskSelection(taskId: string): void {
  const idx = selectedTaskIds.value.indexOf(taskId)
  if (idx >= 0) {
    selectedTaskIds.value.splice(idx, 1)
  } else {
    selectedTaskIds.value.push(taskId)
  }
}

/**
 * 全选/取消全选当前页任务
 */
function toggleSelectAllPage(): void {
  if (selectedTaskIds.value.length === tasks.value.length && tasks.value.length > 0) {
    selectedTaskIds.value = []
  } else {
    selectedTaskIds.value = tasks.value.map((t) => t.id)
  }
}

/**
 * 打开「批量修改任务状态」弹窗（仅在用户明确点击时出现）
 */
function openBatchStatusModal(): void {
  if (selectedTaskIds.value.length === 0) {
    setNotice("warning", "请先勾选要修改状态的任务。")
    return
  }
  const preferred =
    tbStatuses.value.find(
      (s) => s.id !== selectedStatusId.value && (s.name.includes("修改") || s.name.includes("完成")),
    ) ||
    tbStatuses.value.find((s) => s.id !== selectedStatusId.value) ||
    tbStatuses.value[0]
  batchTargetStatusId.value = preferred?.id || ""
  batchUpdateNote.value = ""
  batchStatusModalOpen.value = true
}

/**
 * 一键批量修改选中任务的工作流状态
 */
async function batchUpdateSelectedTaskStatus(): Promise<void> {
  if (selectedTaskIds.value.length === 0) {
    setNotice("warning", "请先勾选要修改状态的任务。")
    return
  }
  if (!batchTargetStatusId.value) {
    setNotice("warning", "请选择目标工作流状态。")
    return
  }
  busy.value = true
  try {
    const res = await callTool<{
      total: number
      succeededIds: string[]
      failedItems: Array<{ taskId: string; error: string }>
    }>("app_batch_update_tb_task_status", {
      taskIds: [...selectedTaskIds.value],
      targetStatusId: batchTargetStatusId.value,
      updateNote: batchUpdateNote.value.trim() || undefined,
      localProjectPath: selectedLocalProjectPath.value || undefined,
      removeLocalPlan: false,
    })
    const targetName =
      tbStatuses.value.find((s) => s.id === batchTargetStatusId.value)?.name ||
      batchTargetStatusId.value
    if (res.failedItems.length === 0) {
      setNotice("success", `已将 ${res.succeededIds.length} 条任务状态修改为「${targetName}」。`)
    } else {
      const failText = res.failedItems.map((f) => `${f.taskId}: ${f.error}`).join("；")
      setNotice(
        "warning",
        `成功修改 ${res.succeededIds.length} 条为「${targetName}」，失败 ${res.failedItems.length} 条（${failText}）。`,
      )
    }
    batchUpdateNote.value = ""
    batchStatusModalOpen.value = false
    await queryTasks(currentPage.value)
  } catch (err) {
    setNotice("error", err instanceof Error ? err.message : String(err))
  } finally {
    busy.value = false
  }
}

/** 任务详情中的图片附件列表 */
const detailImages = computed(() =>
  (detailModal.value?.attachments || []).filter((a) => a.kind === "image"),
)

/** 任务详情中的非图片文件与关联链接列表 */
const detailFilesAndLinks = computed(() =>
  (detailModal.value?.attachments || []).filter((a) => a.kind !== "image"),
)

/** 附件来源中文标签 */
const ATTACHMENT_SOURCE_LABELS: Record<TaskAttachmentItem["source"], string> = {
  note: "任务描述",
  comment: "评论",
  objectlink: "关联链接",
  customfield: "自定义字段",
}

/**
 * 格式化文件字节大小
 */
function formatBytes(size?: number): string {
  if (!size || size <= 0) return ""
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / (1024 * 1024)).toFixed(2)} MB`
}

/**
 * 通过服务端安全代理单张图片为 Data URL（绕开 MCP App 默认 CSP 外链限制）
 */
async function loadSingleAttachmentImage(att: TaskAttachmentItem, taskId: string): Promise<void> {
  if (!detailModal.value || detailModal.value.task.id !== taskId) return
  detailModal.value.imageLoading = { ...detailModal.value.imageLoading, [att.id]: true }
  const nextErrs = { ...detailModal.value.imageErrors }
  delete nextErrs[att.id]
  detailModal.value.imageErrors = nextErrs

  try {
    const res = await callTool<{ dataUrl: string }>("app_fetch_image_data_url", {
      url: att.url,
    })
    if (detailModal.value && detailModal.value.task.id === taskId) {
      detailModal.value.imageDataUrls = {
        ...detailModal.value.imageDataUrls,
        [att.id]: res.dataUrl,
      }
    }
  } catch (err) {
    if (detailModal.value && detailModal.value.task.id === taskId) {
      detailModal.value.imageErrors = {
        ...detailModal.value.imageErrors,
        [att.id]: err instanceof Error ? err.message : String(err),
      }
    }
  } finally {
    if (detailModal.value && detailModal.value.task.id === taskId) {
      detailModal.value.imageLoading = { ...detailModal.value.imageLoading, [att.id]: false }
    }
  }
}

/**
 * 打开任务详情弹窗（展示完整描述、图片、附件、评论与子任务）
 */
async function openTaskDetail(task: TbTask): Promise<void> {
  detailModal.value = {
    task,
    subtasks: [],
    attachments: [],
    comments: [],
    imageDataUrls: {},
    imageErrors: {},
    imageLoading: {},
    loading: true,
    quickStatusId: task.tfsId || batchTargetStatusId.value || "",
  }
  try {
    const res = await callTool<{
      task: TbTask
      subtasks: TbTask[]
      attachments: TaskAttachmentItem[]
      comments: TaskCommentItem[]
    }>("app_get_task_full_detail", { taskId: task.id })
    if (detailModal.value && detailModal.value.task.id === task.id) {
      const atts = res.attachments || []
      detailModal.value = {
        task: res.task,
        subtasks: res.subtasks || [],
        attachments: atts,
        comments: res.comments || [],
        imageDataUrls: {},
        imageErrors: {},
        imageLoading: {},
        loading: false,
        quickStatusId: res.task.tfsId || batchTargetStatusId.value || "",
      }
      // 异步逐张代理加载图片，不阻塞详情文本先渲染
      for (const att of atts) {
        if (att.kind === "image") {
          void loadSingleAttachmentImage(att, task.id)
        }
      }
    }
  } catch (err) {
    if (detailModal.value && detailModal.value.task.id === task.id) {
      detailModal.value.loading = false
    }
    setNotice("warning", `加载任务详情失败: ${err instanceof Error ? err.message : String(err)}`)
  }
}

/**
 * 在任务详情弹窗中直接修改该单条任务状态
 */
async function updateSingleTaskFromDetail(): Promise<void> {
  if (!detailModal.value || !detailModal.value.quickStatusId) return
  const taskId = detailModal.value.task.id
  const targetStatusId = detailModal.value.quickStatusId
  busy.value = true
  try {
    const res = await callTool<{
      total: number
      succeededIds: string[]
      failedItems: Array<{ taskId: string; error: string }>
    }>("app_batch_update_tb_task_status", {
      taskIds: [taskId],
      targetStatusId,
      removeLocalPlan: false,
    })
    if (res.failedItems.length > 0) {
      setNotice("error", res.failedItems[0].error)
      return
    }
    const targetName =
      tbStatuses.value.find((s) => s.id === targetStatusId)?.name || targetStatusId
    setNotice("success", `任务状态已更新为「${targetName}」。`)
    await openTaskDetail(detailModal.value.task)
    await queryTasks(currentPage.value)
  } catch (err) {
    setNotice("error", err instanceof Error ? err.message : String(err))
  } finally {
    busy.value = false
  }
}

/**
 * 发送简短结构化指令到当前对话或新开后台对话
 */
async function sendAgentCommand(text: string, target: "current" | "new" = "current"): Promise<void> {
  if (target === "new") {
    await mcpApp.sendMessage({
      role: "user",
      content: [{ type: "text", text }],
      _meta: { "com.google.antigravity/message": { target: "new" } },
    })
  } else {
    await mcpApp.sendMessage({
      role: "user",
      content: [{ type: "text", text }],
    })
  }
}

/**
 * 根据所选任务的「端」字段自动推导默认需求范围（单端 / 双端）
 */
function inferDefaultPlanScope(selectedTasks: TbTask[]): {
  mode: "single" | "dual"
  reason: string
} {
  const names = selectedTasks
    .map((t) => t.platformName?.trim())
    .filter((n): n is string => Boolean(n))
  const uniqueNames = Array.from(new Set(names))

  if (selectedTasks.some((t) => t.platformScope === "dual")) {
    return {
      mode: "dual",
      reason: `已根据任务「端」字段（${uniqueNames.join(" / ") || "双端"}）自动默认选择「双端」`,
    }
  }

  const hasPc = uniqueNames.some((n) => /pc|电脑|桌面|web/i.test(n))
  const hasMobile = uniqueNames.some((n) => /手机|移动|h5|小程序|app/i.test(n))
  if (hasPc && hasMobile) {
    return {
      mode: "dual",
      reason: `所选任务同时涉及（${uniqueNames.join(" / ")}），已自动默认选择「双端」`,
    }
  }

  if (uniqueNames.length > 0) {
    return {
      mode: "single",
      reason: `已根据任务「端」字段（${uniqueNames.join(" / ")}）自动默认选择「单项目」`,
    }
  }

  return { mode: "single", reason: "" }
}

/**
 * 打开「生成计划配置」弹窗（单项目 / 双端，仅在选定项目 teambitionPlan/ 生成一份计划）
 */
function openGeneratePlanModal(): void {
  if (selectedTaskIds.value.length === 0) {
    setNotice("warning", "请至少勾选一条 Teambition 任务。")
    return
  }
  const currentDir = selectedLocalProjectPath.value || settings.value.localProjects[0]?.path || ""
  const otherProject =
    settings.value.localProjects.find((p) => p.path !== currentDir) || null
  const selectedTasks = tasks.value.filter((t) => selectedTaskIds.value.includes(t.id))
  const inferred = inferDefaultPlanScope(selectedTasks)

  planModal.value = {
    open: true,
    mode: inferred.mode,
    scopeAutoHint: inferred.reason,
    groupingMode: selectedTaskIds.value.length > 1 ? "auto" : "separate",
    mergedTitle: "",
    targetDir: currentDir,
    companionDir: otherProject?.path || "",
    extraNote: "",
    autoExecute: true,
    dispatchMode: canSendMessage.value ? "current" : "draft_only",
  }
}

/**
 * 构造简洁的 AI 细化计划指令（引用已落盘的计划文件，支持智能合并及“细化后立即执行”授权）
 */
function buildRefineCommand(
  projectPath: string,
  plans: LocalPlanItem[],
  groupingMode: "auto" | "merge" | "separate" = "auto",
  autoExecute = false,
): string {
  const files = plans.map((p) => p.filePath).join("、")
  const hasDual = plans.some((p) => p.scope === "dual")
  const dualSuffix = hasDual ? "（含双端需求，请结合两端代码完善）" : ""
  const shouldAutoExecute =
    autoExecute || (plans.length > 0 && plans.every((p) => Boolean(p.autoExecute)))
  const postRefineAction = shouldAutoExecute
    ? `；我已开启「立即执行」授权：细化保存计划后无需停下等待人工审查，请直接按完善后的计划实施代码修改${hasDual ? "（含双端需求，务必先加载 change-application-for-multiple-projects 技能联动双端）" : ""}，完成自测后将计划设为待人工验收（仍勿自动修改 Teambition 远端状态或删除本地计划文件）`
    : "，完善后设为待审查并等待我确认"

  if (plans.length > 1 && groupingMode === "auto") {
    return `/grill-me 请使用 teambition-plan-sync 技能，先结合代码库分析 ${projectPath}/teambitionPlan/ 中这 ${plans.length} 份待细化计划草稿（${files}）是否牵扯相同模块或逻辑交叉${dualSuffix}：如有待决策或存在歧义的设计点，先按 /grill-me 逐个提问并给出推荐方案对齐共识；有逻辑交叉的任务请合并为同一份组合计划（调用 save_project_plan 传入全部关联 taskIds 与 relatedTasks，系统会自动清理已合并的旧草稿），无关联的任务请分别细化为独立计划${shouldAutoExecute ? postRefineAction : "；完善后均设为待审查并等待我确认"}。`
  }
  const hasMergedPlan = plans.some((p) => (p.taskIds?.length || 1) > 1)
  const mergedSuffix = hasMergedPlan ? "（含多任务合并计划，请整合分析逻辑交叉并逐项覆盖验收点）" : ""
  return `/grill-me 请使用 teambition-plan-sync 技能，细化 ${projectPath}/teambitionPlan/ 中待细化的计划文件（${files}）${dualSuffix}${mergedSuffix}（如有未明确的设计决策或边界歧义，先按 /grill-me 逐个提问并给出推荐方案对齐共识）${postRefineAction}。`
}

/**
 * 确认配置：直接落盘计划草稿到 targetDir/teambitionPlan/，并按环境与模式优雅触发 AI 细化
 */
async function confirmGeneratePlans(): Promise<void> {
  if (!planModal.value) return
  const {
    mode,
    groupingMode,
    mergedTitle,
    targetDir,
    companionDir,
    extraNote,
    autoExecute,
    dispatchMode,
  } = planModal.value

  const cleanTarget = targetDir.trim()
  const cleanCompanion = companionDir.trim()

  if (!cleanTarget) {
    setNotice("warning", "请指定保存计划的目标本地项目目录。")
    return
  }

  const taskIdsSnapshot = [...selectedTaskIds.value]
  planModal.value = null
  busy.value = true

  try {
    // 第 1 步：由服务端直接拉取完整图文详情并落盘生成草稿计划文件
    const draftRes = await callTool<{
      createdPlans: LocalPlanItem[]
      failedItems: Array<{ taskId: string; error: string }>
    }>("app_create_plan_drafts", {
      projectPath: cleanTarget,
      taskIds: taskIdsSnapshot,
      scope: mode,
      companionProjectPath: mode === "dual" && cleanCompanion ? cleanCompanion : undefined,
      extraNote: extraNote.trim() || undefined,
      groupingMode: taskIdsSnapshot.length > 1 ? groupingMode : "separate",
      mergedTitle:
        taskIdsSnapshot.length > 1 && groupingMode === "merge" && mergedTitle.trim()
          ? mergedTitle.trim()
          : undefined,
      autoExecute,
    })

    const created = draftRes.createdPlans || []
    const failed = draftRes.failedItems || []
    selectedTaskIds.value = []

    if (cleanTarget === selectedLocalProjectPath.value) {
      await loadLocalPlans()
    }
    await queryTasks(currentPage.value)

    if (created.length === 0) {
      const errDetail = failed.map((f) => `${f.taskId}: ${f.error}`).join("；")
      setNotice("error", `写入计划草稿失败：${errDetail || "未知错误"}`)
      return
    }

    const shortCmd = buildRefineCommand(
      cleanTarget,
      created,
      taskIdsSnapshot.length > 1 ? groupingMode : "separate",
      autoExecute,
    )
    const failSuffix = failed.length > 0 ? `（另有 ${failed.length} 条失败）` : ""
    const mergeHint =
      taskIdsSnapshot.length > 1 && groupingMode === "merge"
        ? `已合并 ${taskIdsSnapshot.length} 个任务写入同一份计划草稿`
        : `已写入 ${created.length} 份${mode === "dual" ? "双端需求" : ""}计划草稿`
    const autoExecHint = autoExecute ? "（已开启：细化后立即执行）" : ""

    // 第 2 步：若在对话侧边栏且用户选择立即由 AI 细化，直接静默派发短指令
    if (canSendMessage.value && dispatchMode !== "draft_only") {
      try {
        await sendAgentCommand(shortCmd, dispatchMode)
        quickActionBar.value = null
        setNotice(
          "success",
          `${mergeHint}到 ${cleanTarget}/teambitionPlan/${failSuffix}，已通知智能体${dispatchMode === "new" ? "在后台新对话" : "在当前对话"}${autoExecute ? "细化并立即执行" : "开始细化"}。`,
        )
        return
      } catch (err) {
        quickActionBar.value = {
          label: `${mergeHint}到 ${cleanTarget}/teambitionPlan/${autoExecHint}，自动唤起对话失败（${err instanceof Error ? err.message : String(err)}）：`,
          command: shortCmd,
          showGoPlans: true,
        }
        setNotice("warning", "计划草稿已落盘，可使用下方快捷口令在对话中细化。")
        return
      }
    }

    // 全页视图或仅存草稿模式：清爽绿色成功反馈 + 轻量一行快捷操作
    quickActionBar.value = {
      label: `${mergeHint}到 ${cleanTarget}/teambitionPlan/${autoExecute ? "（已开启：细化后立即执行）" : "（待 AI 细化）"}`,
      command: shortCmd,
      showGoPlans: true,
    }
    setNotice(
      "success",
      `${mergeHint}到 ${cleanTarget}/teambitionPlan/${autoExecHint}${failSuffix}！`,
    )
  } catch (err) {
    setNotice("error", `生成计划失败: ${err instanceof Error ? err.message : String(err)}`)
  } finally {
    busy.value = false
  }
}

/**
 * 加载目标本地项目 teambitionPlan/ 目录下的所有计划
 */
async function loadLocalPlans(): Promise<void> {
  if (!selectedLocalProjectPath.value) {
    localPlans.value = []
    localProjectDirMissing.value = false
    return
  }
  try {
    const res = await callTool<{
      plans: LocalPlanItem[]
      hasGitignoreRule: boolean
      directoryExists?: boolean
    }>("app_list_local_plans", {
      projectPath: selectedLocalProjectPath.value,
    })
    localProjectDirMissing.value = res.directoryExists === false
    localPlans.value = res.plans || []
    hasGitignoreRule.value =
      res.directoryExists === false ? true : res.hasGitignoreRule !== false
  } catch (err) {
    localPlans.value = []
    setNotice("error", err instanceof Error ? err.message : String(err))
  }
}

/**
 * 调用侧边栏打开计划文件审查；若当前视图不支持侧边栏则打开内嵌预览弹窗
 */
async function openPlanForReview(plan: LocalPlanItem): Promise<void> {
  try {
    const fileUri = `file://${encodeURI(plan.filePath)}`
    const result = await mcpApp.request(
      {
        method: "com.google.antigravity/toggle-aux-pane",
        params: { tabType: "fileView", uri: fileUri },
      },
      z.object({ isError: z.boolean().optional() }).passthrough(),
    )
    if (!result?.isError) {
      setNotice("info", `已在侧边栏打开计划文件：${plan.fileName}`)
      return
    }
  } catch {
    // 宿主不支持 toggle-aux-pane（例如 global 全页模式），回退到内嵌预览
  }

  try {
    const detail = await callTool<{ content: string }>("app_read_local_plan", {
      projectPath: selectedLocalProjectPath.value,
      taskId: plan.taskId,
    })
    previewModal.value = { title: plan.fileName, content: detail.content }
  } catch (err) {
    setNotice("error", err instanceof Error ? err.message : String(err))
  }
}

/**
 * 可靠复制文本到系统剪贴板（优先服务端系统剪贴板工具，兜底浏览器 API）
 */
async function copyTextReliable(text: string): Promise<boolean> {
  try {
    await callTool("app_copy_to_clipboard", { text })
    return true
  } catch {
    // 忽略服务端错误，尝试浏览器 API 兜底
  }
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    // 忽略沙盒权限限制，尝试 execCommand 兜底
  }
  try {
    const el = document.createElement("textarea")
    el.value = text
    el.style.position = "fixed"
    el.style.opacity = "0"
    document.body.appendChild(el)
    el.select()
    const ok = document.execCommand("copy")
    document.body.removeChild(el)
    return ok
  } catch {
    return false
  }
}

/**
 * 在「计划管理」触发 AI 细化草稿计划
 */
async function refineDraftPlans(targetPlans: LocalPlanItem[], target: "current" | "new" = "current"): Promise<void> {
  if (targetPlans.length === 0 || !selectedLocalProjectPath.value) return
  const shortCmd = buildRefineCommand(
    selectedLocalProjectPath.value,
    targetPlans,
    targetPlans.length > 1 ? "auto" : "separate",
  )

  if (!canSendMessage.value) {
    const copied = await copyTextReliable(shortCmd)
    quickActionBar.value = {
      label: copied
        ? "已复制细化口令，可直接到目标项目对话窗口粘贴发送："
        : "自动复制受限，请直接复制下方口令到项目对话窗口：",
      command: shortCmd,
    }
    setNotice(
      copied ? "success" : "info",
      copied ? "已复制一句话细化口令，可在目标项目的对话窗口粘贴发送。" : "已生成细化口令，请从上方输入框复制。",
    )
    return
  }

  busy.value = true
  try {
    await sendAgentCommand(shortCmd, target)
    setNotice("success", `已派发 ${targetPlans.length} 份计划草稿给智能体细化。`)
  } catch (err) {
    setNotice("error", `派发细化失败: ${err instanceof Error ? err.message : String(err)}`)
  } finally {
    busy.value = false
  }
}

/**
 * 勾选计划并触发智能体执行
 */
async function executeSelectedPlans(targetPlans: LocalPlanItem[]): Promise<void> {
  if (targetPlans.length === 0) {
    setNotice("warning", "请至少选择一条待执行的计划。")
    return
  }
  if (!selectedLocalProjectPath.value) return

  if (targetPlans.some((p) => p.planStatus === "draft")) {
    setNotice("warning", "选中的计划中包含「待 AI 细化」草稿，请先点击「AI 细化计划」完善并审查后再执行。")
    return
  }

  // 先标记为 approved
  for (const plan of targetPlans) {
    await callTool("set_project_plan_status", {
      projectPath: selectedLocalProjectPath.value,
      taskId: plan.taskId,
      planStatus: "approved",
    })
  }
  await loadLocalPlans()

  const hasDualPlan = targetPlans.some((p) => p.scope === "dual")
  const planFiles = targetPlans.map((p) => p.filePath).join("、")
  const promptText = `/grill-me 我已完成审查，请使用 teambition-plan-sync 技能按计划文件（${planFiles}）实施代码修改${hasDualPlan ? "（含双端需求，务必先加载 change-application-for-multiple-projects 技能联动双端）" : ""}（实施前如发现存在歧义、未决设计分支或代码现状与计划不一致处，先按 /grill-me 逐个提问并给出推荐方案确认后再改代码），完成后设为待人工验收。`

  if (!canSendMessage.value) {
    const copied = await copyTextReliable(promptText)
    quickActionBar.value = {
      label: copied
        ? "已将计划标为「已批准」并复制执行口令，可到项目对话粘贴发送："
        : "已将计划标为「已批准」，请复制下方执行口令到项目对话：",
      command: promptText,
    }
    setNotice(
      copied ? "success" : "info",
      copied ? "已将计划标为「已批准」，并已复制一句话执行口令到系统剪贴板。" : "已标为「已批准」，请从上方输入框复制执行口令。",
    )
    return
  }

  busy.value = true
  try {
    await sendAgentCommand(promptText, "current")
    setNotice("success", `已派发 ${targetPlans.length} 份计划给智能体执行。`)
    selectedPlanTaskIds.value = []
  } catch (err) {
    setNotice("error", `派发执行指令失败: ${err instanceof Error ? err.message : String(err)}`)
  } finally {
    busy.value = false
  }
}

/**
 * 展开某条计划的人工验收与状态流转面板
 */
async function openAcceptPanel(plan: LocalPlanItem): Promise<void> {
  if (acceptingTaskId.value === plan.taskId) {
    acceptingTaskId.value = null
    return
  }
  acceptingTaskId.value = plan.taskId
  const allIds = plan.taskIds && plan.taskIds.length > 0 ? [...plan.taskIds] : [plan.taskId]
  acceptSelectedTaskIds.value = allIds
  availableStatuses.value = []
  acceptTargetStatusId.value = ""
  acceptUpdateNote.value = ""
  acceptAddComment.value = ""
  acceptRemoveLocalPlan.value = true
  loadingStatuses.value = true

  try {
    const res = await callTool<{
      currentStatus: TbStatus | null
      availableStatuses: TbStatus[]
    }>("app_get_available_statuses", {
      taskId: plan.taskId,
      projectId: plan.projectId || undefined,
    })
    availableStatuses.value = res.availableStatuses || []
    const preferred =
      availableStatuses.value.find((s) => s.kind === "end" || s.name.includes("完成")) ||
      availableStatuses.value[0]
    acceptTargetStatusId.value = preferred?.id || ""
  } catch (err) {
    setNotice("error", `获取可流转状态失败: ${err instanceof Error ? err.message : String(err)}`)
  } finally {
    loadingStatuses.value = false
  }
}

/**
 * 人工验收确认：修改 Teambition 任务状态并按选项清理本地计划
 */
async function confirmUpdateTbStatus(plan: LocalPlanItem): Promise<void> {
  if (!acceptTargetStatusId.value) {
    setNotice("warning", "请先选择要修改到的目标 Teambition 状态。")
    return
  }
  const targetTaskIds =
    acceptSelectedTaskIds.value.length > 0
      ? [...acceptSelectedTaskIds.value]
      : plan.taskIds && plan.taskIds.length > 0
        ? [...plan.taskIds]
        : [plan.taskId]
  busy.value = true
  try {
    const res = await callTool<{
      updatedTask: TbTask | null
      updatedTasks?: TbTask[]
      failedTasks?: Array<{ taskId: string; error: string }>
      removedPlan: { deleted: boolean; fileName: string } | null
      localPlanAlreadyMissing?: boolean
      removePlanError?: string
      commentError?: string
    }>("app_update_tb_task_status", {
      projectPath: selectedLocalProjectPath.value || undefined,
      taskId: targetTaskIds[0],
      taskIds: targetTaskIds,
      targetStatusId: acceptTargetStatusId.value,
      updateNote: acceptUpdateNote.value.trim() || undefined,
      addComment: acceptAddComment.value.trim() || undefined,
      removeLocalPlan: acceptRemoveLocalPlan.value,
    })
    const updatedCount = res.updatedTasks?.length || (res.updatedTask ? 1 : 0)
    const failedList = res.failedTasks || []
    if (failedList.length === 0) {
      acceptingTaskId.value = null
      selectedPlanTaskIds.value = selectedPlanTaskIds.value.filter((id) => id !== plan.taskId)
    }
    await loadLocalPlans()
    if (selectedTbProjectId.value) {
      await queryTasks(currentPage.value)
    }
    const statusName = res.updatedTask?.tfsName || acceptTargetStatusId.value
    const extra = res.removedPlan
      ? `，已移除本地计划 ${res.removedPlan.fileName}`
      : res.localPlanAlreadyMissing
        ? "（本地目录或计划文件已不存在，无需清理）"
        : res.removePlanError
          ? `（本地计划清理失败：${res.removePlanError}）`
          : ""
    const warnComment = res.commentError ? `（备注评论发送失败：${res.commentError}）` : ""
    if (failedList.length > 0) {
      const failDetail = failedList.map((f) => `${f.taskId}: ${f.error}`).join("；")
      setNotice(
        "warning",
        `已更新 ${updatedCount} 条任务为「${statusName}」，${failedList.length} 条失败（已保留本地计划）：${failDetail}`,
      )
    } else {
      const countText = updatedCount > 1 ? `（含 ${updatedCount} 个关联任务）` : ""
      setNotice(
        "success",
        `计划「${plan.title}」${countText}已更新为「${statusName}」${extra}${warnComment}。`,
      )
    }
  } catch (err) {
    setNotice(
      "error",
      `修改远端状态失败（已保留本地计划）：${err instanceof Error ? err.message : String(err)}`,
    )
  } finally {
    busy.value = false
  }
}

/**
 * 手动删除本地计划文件
 */
async function deleteLocalPlan(plan: LocalPlanItem): Promise<void> {
  busy.value = true
  try {
    const res = await callTool<{ deleted: boolean; alreadyMissing?: boolean }>(
      "app_delete_local_plan",
      {
        projectPath: selectedLocalProjectPath.value,
        taskId: plan.taskId,
      },
    )
    selectedPlanTaskIds.value = selectedPlanTaskIds.value.filter((id) => id !== plan.taskId)
    await loadLocalPlans()
    setNotice(
      "success",
      res.alreadyMissing
        ? "本地目录或计划文件已不存在，已从列表移除。"
        : `已移除本地计划 ${plan.fileName}`,
    )
  } catch (err) {
    setNotice("error", err instanceof Error ? err.message : String(err))
  } finally {
    busy.value = false
  }
}

/**
 * 一键为当前目标项目补充 .gitignore 中的 /teambitionPlan/
 */
async function fixProjectGitignore(): Promise<void> {
  if (!selectedLocalProjectPath.value) return
  try {
    const res = await callTool<{ hasIgnoreRule: boolean; updated: boolean }>(
      "app_ensure_plan_gitignore",
      { projectPath: selectedLocalProjectPath.value, write: true },
    )
    hasGitignoreRule.value = res.hasIgnoreRule
    setNotice("success", res.updated ? "已向目标项目 .gitignore 追加 /teambitionPlan/。" : "已存在 /teambitionPlan/ 忽略规则。")
  } catch (err) {
    setNotice("error", err instanceof Error ? err.message : String(err))
  }
}

/**
 * 保存配置与测试连接
 */
async function saveAndTestToken(): Promise<void> {
  testingConn.value = true
  try {
    const testRes = await callTool<{
      connection: { ok: boolean; user?: { name: string }; toolCount?: number; error?: string }
    }>("app_test_connection", {
      teambitionToken: tokenInput.value.trim() || undefined,
    })
    connectionInfo.value = {
      ok: testRes.connection.ok,
      userName: testRes.connection.user?.name,
      toolCount: testRes.connection.toolCount,
      error: testRes.connection.error,
    }
    if (!testRes.connection.ok) {
      setNotice("error", `连接校验失败：${testRes.connection.error}`)
      return
    }
    const saveRes = await callTool<{ settings: MaskedSettings }>("app_save_settings", {
      teambitionToken: tokenInput.value.trim() || undefined,
      defaultPageSize: settings.value.defaultPageSize,
    })
    settings.value = saveRes.settings
    tokenInput.value = ""
    setNotice(
      "success",
      `连接成功！当前账号：${testRes.connection.user?.name || "未知"}，已发现 ${testRes.connection.toolCount} 个远端工具。`,
    )
    await loadTbProjects(selectedTbProjectId.value)
  } catch (err) {
    setNotice("error", err instanceof Error ? err.message : String(err))
  } finally {
    testingConn.value = false
  }
}

/**
 * 新增本地项目条目并保存
 */
async function addLocalProject(): Promise<void> {
  const name = newProjName.value.trim()
  const dirPath = newProjPath.value.trim()
  if (!name || !dirPath) {
    setNotice("warning", "请同时填写项目名称与绝对路径。")
    return
  }
  const updatedList = [
    ...settings.value.localProjects.map(({ id, name: itemName, path: itemPath }) => ({
      id,
      name: itemName,
      path: itemPath,
    })),
    { id: `proj-${Date.now()}`, name, path: dirPath },
  ]
  const res = await callTool<{ settings: MaskedSettings }>("app_save_settings", {
    localProjects: updatedList,
  })
  settings.value = res.settings
  newProjName.value = ""
  newProjPath.value = ""
  if (!selectedLocalProjectPath.value) {
    selectedLocalProjectPath.value =
      res.settings.localProjects.find((p) => p.exists !== false)?.path ||
      res.settings.localProjects[0]?.path ||
      ""
  }
  setNotice("success", `已添加本地项目「${name}」。`)
}

/**
 * 删除本地项目条目
 */
async function removeLocalProject(projPath: string): Promise<void> {
  const nextList = settings.value.localProjects
    .filter((p) => p.path !== projPath)
    .map(({ id, name, path: itemPath }) => ({ id, name, path: itemPath }))
  const nextBindings = Object.fromEntries(
    Object.entries(settings.value.projectBindings).filter(([, boundPath]) => boundPath !== projPath),
  )
  const res = await callTool<{ settings: MaskedSettings }>("app_save_settings", {
    localProjects: nextList,
    projectBindings: nextBindings,
  })
  settings.value = res.settings
  if (selectedLocalProjectPath.value === projPath) {
    selectedLocalProjectPath.value =
      res.settings.localProjects.find((p) => p.exists !== false)?.path ||
      res.settings.localProjects[0]?.path ||
      ""
  }
  if (editingProjectId.value) {
    editingProjectId.value = null
  }
  setNotice("success", "已移除本地项目条目。")
}

/**
 * 开始编辑本地项目条目
 */
function startEditLocalProject(proj: LocalProjectItem): void {
  editingProjectId.value = proj.id
  editingProjName.value = proj.name
  editingProjPath.value = proj.path
}

/**
 * 取消编辑本地项目条目
 */
function cancelEditLocalProject(): void {
  editingProjectId.value = null
  editingProjName.value = ""
  editingProjPath.value = ""
}

/**
 * 保存编辑后的本地项目别名与路径，并同步更新绑定映射和当前选中目录
 */
async function saveEditLocalProject(proj: LocalProjectItem): Promise<void> {
  const nextName = editingProjName.value.trim()
  const nextPath = editingProjPath.value.trim()
  if (!nextName || !nextPath) {
    setNotice("warning", "请同时填写项目别名与绝对路径。")
    return
  }
  const oldPath = proj.path
  const nextList = settings.value.localProjects.map((p) =>
    p.id === proj.id
      ? { id: p.id, name: nextName, path: nextPath }
      : { id: p.id, name: p.name, path: p.path },
  )
  const nextBindings = Object.fromEntries(
    Object.entries(settings.value.projectBindings).map(([tbId, boundPath]) => [
      tbId,
      boundPath === oldPath ? nextPath : boundPath,
    ]),
  )
  const res = await callTool<{ settings: MaskedSettings }>("app_save_settings", {
    localProjects: nextList,
    projectBindings: nextBindings,
  })
  settings.value = res.settings
  const savedItem = res.settings.localProjects.find((p) => p.id === proj.id)
  const resolvedNextPath = savedItem?.path || nextPath
  if (selectedLocalProjectPath.value === oldPath) {
    selectedLocalProjectPath.value = resolvedNextPath
  }
  cancelEditLocalProject()
  setNotice("success", `已更新本地项目「${nextName}」路径。`)
}

/**
 * 绑定当前 Teambition 项目与当前本地项目
 */
async function bindCurrentProjects(): Promise<void> {
  if (!selectedTbProjectId.value || !selectedLocalProjectPath.value) {
    setNotice("warning", "请先选择 Teambition 项目与本地项目。")
    return
  }
  const nextBindings = {
    ...settings.value.projectBindings,
    [selectedTbProjectId.value]: selectedLocalProjectPath.value,
  }
  const res = await callTool<{ settings: MaskedSettings }>("app_save_settings", {
    projectBindings: nextBindings,
  })
  settings.value = res.settings
  setNotice(
    "success",
    `已绑定「${selectedTbProject.value?.name || selectedTbProjectId.value}」→ ${selectedLocalProjectPath.value}`,
  )
}

/**
 * 复制一句快捷口令到剪贴板
 */
async function copyQuickCommand(): Promise<void> {
  if (!quickActionBar.value) return
  const ok = await copyTextReliable(quickActionBar.value.command)
  if (ok) {
    setNotice("success", "已复制口令到系统剪贴板，可直接在项目对话窗口粘贴发送。")
  } else {
    setNotice("warning", "自动复制受限，请直接点击下方口令框全选并按 Cmd+C 复制。")
  }
}

/**
 * 打开外部链接
 */
function openExternalUrl(url: string): void {
  mcpApp.openLink({ url }).catch(() => {
    window.open(url, "_blank", "noopener")
  })
}

watch(selectedLocalProjectPath, () => {
  acceptingTaskId.value = null
  selectedPlanTaskIds.value = []
  loadLocalPlans()
  if (selectedTbProjectId.value) {
    queryTasks(currentPage.value)
  }
})

onMounted(async () => {
  mcpApp.ontoolresult = (result) => {
    const data = result.structuredContent as
      | {
          initialTab?: "tasks" | "plans" | "settings"
          initialProjectPath?: string
          initialTbProjectId?: string
        }
      | undefined
    if (data?.initialTab) activeTab.value = data.initialTab
    if (data?.initialProjectPath) selectedLocalProjectPath.value = data.initialProjectPath
    if (data?.initialTbProjectId) selectedTbProjectId.value = data.initialTbProjectId
  }

  mcpApp.onhostcontextchanged = (ctx) => {
    if (ctx.theme) applyDocumentTheme(ctx.theme)
    if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables)
  }

  await mcpApp.connect()
  const ctx = mcpApp.getHostContext()
  if (ctx?.theme) applyDocumentTheme(ctx.theme)
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables)

  const caps = mcpApp.getHostCapabilities()
  canSendMessage.value = Boolean((caps as { message?: unknown } | undefined)?.message)

  await loadSettingsAndInit(selectedTbProjectId.value, selectedLocalProjectPath.value)
})

onBeforeUnmount(() => {
  for (const timer of toastTimers.values()) {
    clearTimeout(timer)
  }
  toastTimers.clear()
})
</script>

<template>
  <div class="hub-shell">
    <TransitionGroup name="el-msg" tag="div" class="message-stack" aria-live="polite">
      <div
        v-for="msg in toastMessages"
        :key="msg.id"
        class="el-message-item"
        :class="`el-message-${msg.type}`"
        role="status"
        @mouseenter="pauseToastTimer(msg.id)"
        @mouseleave="resumeToastTimer(msg.id)"
      >
        <span class="el-message-icon" aria-hidden="true">
          {{ msg.type === 'success' ? '✓' : msg.type === 'error' ? '✕' : msg.type === 'warning' ? '!' : 'i' }}
        </span>
        <span class="el-message-text">{{ msg.text }}</span>
        <button
          class="el-message-close"
          type="button"
          title="关闭提示"
          @click="dismissToast(msg.id)"
        >
          ×
        </button>
      </div>
    </TransitionGroup>

    <header class="hub-header">
      <div class="hub-brand">
        <span class="hub-status-dot" :class="{ connected: connectionInfo.ok }" />
        <span class="hub-title">Teambition 计划联动</span>
        <span class="muted">v1.0.17</span>
        <span v-if="connectionInfo.userName" class="muted">
          ({{ connectionInfo.userName }})
        </span>
      </div>

      <div class="hub-header-actions">
        <select
          v-model="selectedLocalProjectPath"
          class="select"
          style="width: auto; max-width: 220px"
          title="目标本地项目"
        >
          <option value="" disabled>选择目标本地项目</option>
          <option
            v-for="proj in settings.localProjects"
            :key="proj.id"
            :value="proj.path"
          >
            {{ proj.name }}{{ proj.exists === false ? "（目录不存在）" : "" }}
          </option>
        </select>
        <button
          class="btn btn-sm"
          :disabled="busy"
          @click="loadSettingsAndInit(selectedTbProjectId, selectedLocalProjectPath)"
        >
          刷新
        </button>
      </div>
    </header>

    <nav class="hub-tabs">
      <button
        class="hub-tab"
        :class="{ active: activeTab === 'tasks' }"
        @click="activeTab = 'tasks'"
      >
        任务筛选 ({{ totalMatched }})
      </button>
      <button
        class="hub-tab"
        :class="{ active: activeTab === 'plans' }"
        @click="activeTab = 'plans'; loadLocalPlans()"
      >
        计划管理 ({{ localPlans.length }})
      </button>
      <button
        class="hub-tab"
        :class="{ active: activeTab === 'settings' }"
        @click="activeTab = 'settings'"
      >
        设置与映射
      </button>
    </nav>

    <main class="hub-body">
      <div v-if="quickActionBar" class="panel-card" style="border-color: var(--color-border-success, #00b42a)">
        <div class="row-between">
          <span style="font-weight: 500">{{ quickActionBar.label }}</span>
          <div class="row-actions">
            <button
              v-if="quickActionBar.showGoPlans"
              class="btn btn-sm"
              @click="activeTab = 'plans'; loadLocalPlans(); quickActionBar = null"
            >
              去计划管理查看
            </button>
            <button class="btn btn-sm btn-primary" @click="copyQuickCommand">
              复制口令
            </button>
            <button class="btn btn-sm" @click="quickActionBar = null">关闭</button>
          </div>
        </div>
        <input
          class="input"
          readonly
          :value="quickActionBar.command"
          title="点击自动全选，可直接 Cmd+C 复制"
          @focus="(e) => (e.target as HTMLInputElement).select()"
        />
      </div>

      <!-- Tab 1: 任务筛选 -->
      <section v-if="activeTab === 'tasks'" class="list-stack">
        <div v-if="!settings.hasToken" class="banner warning">
          <span>尚未配置 Teambition User Token，请先前往「设置与映射」填入。</span>
          <button class="btn btn-sm btn-primary" @click="activeTab = 'settings'">去设置</button>
        </div>

        <div class="panel-card">
          <div class="filter-grid">
            <div class="field">
              <label class="field-label">搜索 Teambition 项目</label>
              <div style="display: flex; gap: 4px">
                <input
                  v-model="projectSearchKeyword"
                  class="input"
                  placeholder="项目关键词..."
                  @keyup.enter="loadTbProjects()"
                />
                <button class="btn btn-sm" @click="loadTbProjects()">搜</button>
              </div>
            </div>

            <div class="field">
              <label class="field-label">当前 Teambition 项目</label>
              <select
                v-model="selectedTbProjectId"
                class="select"
                @change="onTbProjectChanged"
              >
                <option value="" disabled>请选择项目</option>
                <option v-for="p in tbProjects" :key="p.id" :value="p.id">
                  {{ p.name }}
                </option>
              </select>
            </div>

            <div class="field">
              <label class="field-label">任务标题关键词</label>
              <div style="display: flex; gap: 4px">
                <input
                  v-model="taskKeyword"
                  class="input"
                  placeholder="过滤任务标题/描述..."
                  @keyup.enter="queryTasks(1)"
                />
                <button class="btn btn-sm" @click="queryTasks(1)">筛选</button>
              </div>
            </div>
          </div>

          <div v-if="tbStatuses.length > 0" class="field">
            <label class="field-label">工作流状态（单选）</label>
            <div class="chip-row">
              <button
                v-for="st in tbStatuses"
                :key="st.id"
                class="chip"
                :class="{ selected: selectedStatusId === st.id }"
                @click="selectStatusFilter(st.id)"
              >
                {{ st.name }}
              </button>
            </div>
          </div>

          <div class="row-between">
            <div class="row-actions">
              <label style="display: flex; align-items: center; gap: 4px; cursor: pointer">
                <input v-model="assignedToMe" type="checkbox" @change="queryTasks(1)" />
                <span>仅看指派给我</span>
              </label>
              <label style="display: flex; align-items: center; gap: 4px; cursor: pointer">
                <input v-model="includeUnassigned" type="checkbox" @change="queryTasks(1)" />
                <span>未指定人员</span>
              </label>
              <label style="display: flex; align-items: center; gap: 4px; cursor: pointer">
                <input v-model="hideExisting" type="checkbox" @change="queryTasks(1)" />
                <span>隐藏已有计划</span>
              </label>
            </div>

            <div class="row-actions">
              <span class="muted">每页</span>
              <select
                v-model.number="pageSize"
                class="select"
                style="width: auto"
                @change="queryTasks(1)"
              >
                <option :value="10">10 条</option>
                <option :value="20">20 条</option>
                <option :value="50">50 条</option>
              </select>
            </div>
          </div>

          <div v-if="tasks.length > 0" class="row-between" style="padding-top: 4px; border-top: 1px solid var(--color-border-secondary, #e5e6eb)">
            <label style="display: flex; align-items: center; gap: 6px; cursor: pointer">
              <input
                type="checkbox"
                :checked="selectedTaskIds.length === tasks.length && tasks.length > 0"
                @change="toggleSelectAllPage"
              />
              <span>全选本页（已选 {{ selectedTaskIds.length }} / {{ tasks.length }}）</span>
            </label>
            <button
              v-if="selectedTaskIds.length > 0"
              class="btn btn-sm"
              @click="selectedTaskIds = []"
            >
              清空勾选
            </button>
          </div>
        </div>

        <div v-if="busy && tasks.length === 0" class="panel-card">
          <span class="muted">正在从 Teambition 拉取任务...</span>
        </div>

        <div v-else-if="tasks.length === 0" class="panel-card">
          <span class="muted">当前筛选条件下暂无任务。可尝试切换状态、取消「隐藏已有计划」或刷新。</span>
        </div>

        <div v-else class="list-stack">
          <div
            v-for="task in tasks"
            :key="task.id"
            class="item-card"
            :class="{ checked: selectedTaskIds.includes(task.id) }"
          >
            <div class="item-head">
              <label class="item-title-wrap" style="cursor: pointer">
                <input
                  type="checkbox"
                  :checked="selectedTaskIds.includes(task.id)"
                  @change="toggleTaskSelection(task.id)"
                />
                <span class="item-title">
                  <span v-if="task.uniqueId" class="muted">#{{ task.uniqueId }} </span>
                  {{ task.content }}
                </span>
              </label>
              <div class="row-actions">
                <button
                  class="btn btn-sm"
                  title="查看完整任务详情与描述"
                  @click="openTaskDetail(task)"
                >
                  查看详情
                </button>
                <button
                  class="btn btn-sm"
                  title="在浏览器打开 Teambition 任务"
                  @click="openExternalUrl(task.taskUrl)"
                >
                  原任务
                </button>
              </div>
            </div>

            <div class="badge-row">
              <span
                class="badge"
                :class="task.priority >= 1 ? 'badge-urgent' : 'badge-info'"
              >
                {{ task.priorityName || "普通" }}
              </span>
              <span class="badge">{{ task.tfsName || "未知状态" }}</span>
              <span
                v-if="task.platformName"
                class="badge"
                :class="task.platformScope === 'dual' ? 'badge-warning' : 'badge-info'"
              >
                端: {{ task.platformName }}
              </span>
              <span v-if="task.sfcName" class="badge">{{ task.sfcName }}</span>
              <span class="badge">执行人: {{ task.executorName || "未指派" }}</span>
              <span v-if="task.hasLocalPlan" class="badge badge-success">
                已有计划 ({{ PLAN_STATUS_LABELS[task.localPlanStatus || "pending_review"] }})
              </span>
            </div>

            <div v-if="task.note" class="muted" style="white-space: nowrap; overflow: hidden; text-overflow: ellipsis">
              {{ task.note }}
            </div>
          </div>
        </div>

        <div class="row-between">
          <span class="muted">第 {{ currentPage }} 页 · 共匹配 {{ totalMatched }} 条</span>
          <div class="row-actions">
            <button
              class="btn btn-sm"
              :disabled="busy || currentPage <= 1"
              @click="queryTasks(currentPage - 1)"
            >
              上一页
            </button>
            <button
              class="btn btn-sm"
              :disabled="busy || !hasMoreTasks"
              @click="queryTasks(currentPage + 1)"
            >
              下一页
            </button>
          </div>
        </div>
      </section>

      <!-- Tab 2: 计划管理 -->
      <section v-if="activeTab === 'plans'" class="list-stack">
        <div v-if="localProjectDirMissing && selectedLocalProjectPath" class="banner warning">
          <span>当前本地项目目录已不存在（可能已删除分支/工作树）：{{ selectedLocalProjectPath }}。您仍可在「任务筛选」修改远端任务状态，或前往设置清理/切换目录。</span>
          <button class="btn btn-sm btn-primary" @click="activeTab = 'settings'">去设置管理</button>
        </div>

        <div v-if="!hasGitignoreRule && selectedLocalProjectPath" class="banner warning">
          <span>目标项目 .gitignore 尚未忽略 /teambitionPlan/，建议添加以免误提交临时计划。</span>
          <button class="btn btn-sm btn-primary" @click="fixProjectGitignore">一键添加</button>
        </div>

        <div class="panel-card">
          <div class="row-between">
            <div class="chip-row">
              <button
                class="chip"
                :class="{ selected: planStatusFilter === 'all' }"
                @click="planStatusFilter = 'all'"
              >
                全部 ({{ localPlans.length }})
              </button>
              <button
                v-for="(label, key) in PLAN_STATUS_LABELS"
                :key="key"
                class="chip"
                :class="{ selected: planStatusFilter === key }"
                @click="planStatusFilter = key"
              >
                {{ label }}
              </button>
            </div>

            <div class="row-actions">
              <button
                class="btn btn-sm"
                :disabled="busy || !localPlans.some((p) => selectedPlanTaskIds.includes(p.taskId) && p.planStatus === 'draft')"
                @click="refineDraftPlans(localPlans.filter((p) => selectedPlanTaskIds.includes(p.taskId) && p.planStatus === 'draft'), 'current')"
              >
                AI 细化已选
              </button>
              <button
                class="btn btn-sm btn-primary"
                :disabled="busy || selectedPlanTaskIds.length === 0"
                @click="executeSelectedPlans(localPlans.filter((p) => selectedPlanTaskIds.includes(p.taskId)))"
              >
                执行已选 ({{ selectedPlanTaskIds.length }})
              </button>
            </div>
          </div>
          <div class="muted">计划目录：{{ selectedLocalProjectPath ? `${selectedLocalProjectPath}/teambitionPlan` : "未选择本地项目" }}</div>
        </div>

        <div v-if="filteredPlans.length === 0" class="panel-card">
          <span class="muted">当前项目 teambitionPlan/ 目录下暂无符合条件的计划文件。</span>
        </div>

        <div v-else class="list-stack">
          <div v-for="plan in filteredPlans" :key="plan.taskId" class="item-card">
            <div class="item-head">
              <label class="item-title-wrap" style="cursor: pointer">
                <input
                  type="checkbox"
                  :checked="selectedPlanTaskIds.includes(plan.taskId)"
                  @change="
                    selectedPlanTaskIds.includes(plan.taskId)
                      ? (selectedPlanTaskIds = selectedPlanTaskIds.filter((id) => id !== plan.taskId))
                      : selectedPlanTaskIds.push(plan.taskId)
                  "
                />
                <span class="item-title">{{ plan.title }}</span>
              </label>

              <span
                class="badge"
                :class="
                  plan.planStatus === 'pending_acceptance'
                    ? 'badge-success'
                    : plan.planStatus === 'in_progress'
                      ? 'badge-info'
                      : 'badge-warning'
                "
              >
                {{ PLAN_STATUS_LABELS[plan.planStatus] }}
              </span>
            </div>

            <div class="badge-row">
              <span v-if="(plan.taskIds?.length || 1) > 1" class="badge badge-info">
                合并 {{ plan.taskIds?.length }} 个任务
              </span>
              <span v-if="plan.scope === 'dual'" class="badge badge-info">双端需求</span>
              <span v-if="plan.autoExecute && plan.planStatus === 'draft'" class="badge badge-warning">
                细化后立即执行
              </span>
              <span class="badge">{{ plan.projectName || "未知项目" }}</span>
              <span class="badge">原状态: {{ plan.tbStatusName || "未知" }}</span>
              <span class="badge">{{ plan.priority }}</span>
              <span class="muted">{{ plan.fileName }}</span>
            </div>

            <div
              v-if="plan.relatedTasks && plan.relatedTasks.length > 1"
              class="panel-card"
              style="padding: 6px 8px; gap: 4px"
            >
              <div
                v-for="rt in plan.relatedTasks"
                :key="rt.taskId"
                class="row-between"
                style="gap: 6px"
              >
                <span class="muted" style="flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
                  • <span v-if="rt.uniqueId">#{{ rt.uniqueId }} </span>{{ rt.title }}
                </span>
                <button class="btn btn-sm" @click="openExternalUrl(rt.taskUrl)">原任务</button>
              </div>
            </div>

            <div class="row-actions">
              <button class="btn btn-sm" @click="openPlanForReview(plan)">打开审查</button>
              <button
                v-if="plan.planStatus === 'draft'"
                class="btn btn-sm btn-primary"
                :disabled="busy"
                @click="refineDraftPlans([plan], 'current')"
              >
                AI 细化计划
              </button>
              <button
                v-else
                class="btn btn-sm btn-primary"
                :disabled="busy"
                @click="executeSelectedPlans([plan])"
              >
                执行计划
              </button>
              <button
                class="btn btn-sm btn-success"
                :disabled="busy"
                @click="openAcceptPanel(plan)"
              >
                {{ acceptingTaskId === plan.taskId ? "收起验收" : "验收并改状态" }}
              </button>
              <button class="btn btn-sm" @click="openExternalUrl(plan.taskUrl)">Teambition</button>
              <button class="btn btn-sm btn-danger" :disabled="busy" @click="deleteLocalPlan(plan)">
                删除计划
              </button>
            </div>

            <!-- 人工验收后手动修改任务状态面板 -->
            <div v-if="acceptingTaskId === plan.taskId" class="accept-box">
              <div class="row-between">
                <strong>人工验收完成 — 手动修改 Teambition 任务状态</strong>
                <span v-if="loadingStatuses" class="muted">加载可选状态中...</span>
              </div>

              <div class="field">
                <label class="field-label">目标工作流状态（实时读取自 Teambition）</label>
                <select v-model="acceptTargetStatusId" class="select">
                  <option value="" disabled>请选择目标状态</option>
                  <option v-for="st in availableStatuses" :key="st.id" :value="st.id">
                    {{ st.name }} ({{ st.kind }})
                  </option>
                </select>
              </div>

              <div class="field">
                <label class="field-label">状态流转说明（可选，部分工作流校验必填）</label>
                <input
                  v-model="acceptUpdateNote"
                  class="input"
                  placeholder="例如：人工验收通过，功能与样式符合预期"
                />
              </div>

              <div class="field">
                <label class="field-label">同时发表任务评论（可选）</label>
                <input
                  v-model="acceptAddComment"
                  class="input"
                  placeholder="留空则不额外发评论"
                />
              </div>

              <div
                v-if="(plan.taskIds?.length || 1) > 1"
                class="field"
              >
                <label class="field-label">同步修改以下关联 Teambition 任务状态</label>
                <div class="list-stack" style="gap: 4px">
                  <label
                    v-for="tid in plan.taskIds"
                    :key="tid"
                    style="display: flex; align-items: center; gap: 6px; cursor: pointer"
                  >
                    <input
                      type="checkbox"
                      :checked="acceptSelectedTaskIds.includes(tid)"
                      @change="
                        acceptSelectedTaskIds.includes(tid)
                          ? (acceptSelectedTaskIds = acceptSelectedTaskIds.filter((id) => id !== tid))
                          : acceptSelectedTaskIds.push(tid)
                      "
                    />
                    <span>
                      {{
                        plan.relatedTasks?.find((r) => r.taskId === tid)?.title || tid
                      }}
                    </span>
                  </label>
                </div>
              </div>

              <label style="display: flex; align-items: center; gap: 6px; cursor: pointer">
                <input v-model="acceptRemoveLocalPlan" type="checkbox" />
                <span>远端状态更新并回查成功后，自动移除本地计划文件</span>
              </label>

              <div class="row-actions">
                <button
                  class="btn btn-sm btn-success"
                  :disabled="busy || !acceptTargetStatusId || ((plan.taskIds?.length || 1) > 1 && acceptSelectedTaskIds.length === 0)"
                  @click="confirmUpdateTbStatus(plan)"
                >
                  确认修改任务状态{{ (plan.taskIds?.length || 1) > 1 ? ` (${acceptSelectedTaskIds.length})` : "" }}
                </button>
                <button class="btn btn-sm" @click="acceptingTaskId = null">取消</button>
              </div>
            </div>
          </div>
        </div>
      </section>

      <!-- Tab 3: 设置与映射 -->
      <section v-if="activeTab === 'settings'" class="list-stack">
        <div class="panel-card">
          <strong>Teambition 连接凭据（仅存本机私有配置）</strong>
          <div class="muted">
            当前状态：
            {{ settings.hasToken ? `已配置 (${settings.tokenPreview})` : "未配置" }}
            <span v-if="connectionInfo.ok">
              · 已连通（{{ connectionInfo.userName }}，共 {{ connectionInfo.toolCount }} 个远端工具）
            </span>
          </div>
          <div class="field">
            <label class="field-label">个人 User Token（留空点击测试则沿用已保存 Token）</label>
            <input
              v-model="tokenInput"
              type="password"
              class="input"
              placeholder="粘贴从 open.teambition.com/user-mcp 获取的 u-... Token"
            />
          </div>
          <div class="row-actions">
            <button
              class="btn btn-primary"
              :disabled="testingConn"
              @click="saveAndTestToken"
            >
              {{ testingConn ? "测试中..." : "保存并测试连接" }}
            </button>
            <button
              class="btn"
              @click="openExternalUrl('https://open.teambition.com/user-mcp')"
            >
              前往获取 Token
            </button>
          </div>
        </div>

        <div class="panel-card">
          <strong>本地项目列表</strong>
          <div class="list-stack">
            <div
              v-for="proj in settings.localProjects"
              :key="proj.id"
              class="list-stack"
              style="padding: 8px; border: 1px solid var(--color-border-secondary, #e5e6eb); border-radius: 6px"
            >
              <div v-if="editingProjectId === proj.id" class="list-stack">
                <div class="filter-grid">
                  <div class="field">
                    <label class="field-label">项目别名</label>
                    <input v-model="editingProjName" class="input" placeholder="如：构件模版-PC" />
                  </div>
                  <div class="field">
                    <label class="field-label">本地项目绝对路径</label>
                    <input v-model="editingProjPath" class="input" placeholder="/Users/.../repo" />
                  </div>
                </div>
                <div class="row-actions">
                  <button class="btn btn-sm btn-primary" @click="saveEditLocalProject(proj)">保存</button>
                  <button class="btn btn-sm" @click="cancelEditLocalProject">取消</button>
                </div>
              </div>
              <div v-else class="row-between">
                <div>
                  <div class="row-actions">
                    <strong>{{ proj.name }}</strong>
                    <span v-if="proj.exists === false" class="badge badge-urgent">目录不存在</span>
                  </div>
                  <div class="muted">{{ proj.path }}</div>
                </div>
                <div class="row-actions">
                  <button class="btn btn-sm" @click="startEditLocalProject(proj)">编辑</button>
                  <button class="btn btn-sm btn-danger" @click="removeLocalProject(proj.path)">
                    移除
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div class="filter-grid">
            <div class="field">
              <label class="field-label">新项目别名</label>
              <input v-model="newProjName" class="input" placeholder="如：构件模版-PC" />
            </div>
            <div class="field">
              <label class="field-label">本地项目绝对路径</label>
              <input v-model="newProjPath" class="input" placeholder="/Users/.../repo" />
            </div>
          </div>
          <div>
            <button class="btn btn-sm btn-primary" @click="addLocalProject">添加本地项目</button>
          </div>
        </div>

        <div class="panel-card">
          <strong>Teambition 项目 ↔ 本地项目绑定</strong>
          <div class="muted">
            绑定后，在「任务筛选」切换 Teambition 项目时会自动切换到对应的本地项目目录。
          </div>
          <div class="row-between">
            <span class="muted">
              当前选中：{{ selectedTbProject?.name || "未选 Teambition 项目" }} →
              {{ selectedLocalProjectPath || "未选本地项目" }}
            </span>
            <button class="btn btn-sm btn-primary" @click="bindCurrentProjects">
              绑定当前组合
            </button>
          </div>
        </div>
      </section>
    </main>

    <!-- 底部操作栏（任务筛选页显示） -->
    <footer v-if="activeTab === 'tasks'" class="sticky-footer">
      <div class="muted">
        已选 <strong>{{ selectedTaskIds.length }}</strong> 条 · 默认目录：
        <strong>{{ settings.localProjects.find((p) => p.path === selectedLocalProjectPath)?.name || "未选择" }}</strong>
      </div>
      <div class="row-actions">
        <button
          class="btn"
          :disabled="busy || selectedTaskIds.length === 0 || tbStatuses.length === 0"
          @click="openBatchStatusModal"
        >
          修改任务状态
        </button>
        <button
          class="btn btn-primary"
          :disabled="busy || selectedTaskIds.length === 0"
          @click="openGeneratePlanModal"
        >
          为选中任务生成计划 ({{ selectedTaskIds.length }})
        </button>
      </div>
    </footer>

    <!-- 批量修改任务状态弹窗（用户明确点击后弹出） -->
    <div v-if="batchStatusModalOpen" class="preview-modal" @click.self="batchStatusModalOpen = false">
      <div class="preview-dialog" style="width: min(520px, 100%)">
        <div class="hub-header">
          <strong>批量修改任务状态（已选 {{ selectedTaskIds.length }} 条）</strong>
          <button class="btn btn-sm" @click="batchStatusModalOpen = false">取消</button>
        </div>

        <div class="dialog-body">
          <div class="field">
            <label class="field-label">将以下任务流转到目标状态</label>
            <div class="panel-card" style="max-height: 120px; overflow-y: auto; gap: 4px">
              <div
                v-for="t in tasks.filter((item) => selectedTaskIds.includes(item.id))"
                :key="t.id"
                class="muted"
              >
                • <span v-if="t.uniqueId">#{{ t.uniqueId }} </span>{{ t.content }}（当前：{{ t.tfsName || "未知" }}）
              </div>
            </div>
          </div>

          <div class="field">
            <label class="field-label">目标工作流状态</label>
            <select v-model="batchTargetStatusId" class="select">
              <option value="" disabled>请选择目标状态</option>
              <option v-for="st in tbStatuses" :key="st.id" :value="st.id">
                {{ st.name }}
              </option>
            </select>
          </div>

          <div class="field">
            <label class="field-label">流转说明（可选）</label>
            <input
              v-model="batchUpdateNote"
              class="input"
              placeholder="例如：已完成开发修改，待测试"
            />
          </div>
        </div>

        <div class="dialog-footer">
          <button class="btn btn-sm" @click="batchStatusModalOpen = false">取消</button>
          <button
            class="btn btn-sm btn-success"
            :disabled="busy || !batchTargetStatusId"
            @click="batchUpdateSelectedTaskStatus"
          >
            确认修改状态 ({{ selectedTaskIds.length }})
          </button>
        </div>
      </div>
    </div>

    <!-- 任务详情弹窗 -->
    <div v-if="detailModal" class="preview-modal" @click.self="detailModal = null">
      <div class="preview-dialog">
        <div class="hub-header">
          <div style="display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1">
            <span v-if="detailModal.task.uniqueId" class="muted">
              #{{ detailModal.task.uniqueId }}
            </span>
            <strong style="word-break: break-word">{{ detailModal.task.content }}</strong>
          </div>
          <div class="row-actions">
            <button class="btn btn-sm" @click="openExternalUrl(detailModal.task.taskUrl)">
              浏览器打开
            </button>
            <button class="btn btn-sm" @click="detailModal = null">关闭</button>
          </div>
        </div>

        <div class="dialog-body">
          <div v-if="detailModal.loading" class="muted">正在加载完整详情与子任务...</div>

          <div class="meta-grid">
            <div><span class="muted">项目：</span>{{ detailModal.task.projectName || "未知" }}</div>
            <div><span class="muted">类型：</span>{{ detailModal.task.sfcName || "任务" }}</div>
            <div><span class="muted">状态：</span>{{ detailModal.task.tfsName || "未知" }}</div>
            <div><span class="muted">端：</span>{{ detailModal.task.platformName || "未设置" }}</div>
            <div><span class="muted">优先级：</span>{{ detailModal.task.priorityName || "普通" }}</div>
            <div><span class="muted">执行人：</span>{{ detailModal.task.executorName || "未指派" }}</div>
            <div><span class="muted">创建人：</span>{{ detailModal.task.creatorName || "未知" }}</div>
            <div><span class="muted">创建时间：</span>{{ detailModal.task.created ? detailModal.task.created.slice(0, 16).replace("T", " ") : "-" }}</div>
            <div><span class="muted">截止时间：</span>{{ detailModal.task.dueDate ? detailModal.task.dueDate.slice(0, 16).replace("T", " ") : "无" }}</div>
          </div>

          <div v-if="detailModal.task.tagNames && detailModal.task.tagNames.length > 0" class="badge-row">
            <span class="muted">标签：</span>
            <span v-for="tag in detailModal.task.tagNames" :key="tag" class="badge badge-info">
              {{ tag }}
            </span>
          </div>

          <div class="field">
            <label class="field-label">任务详细描述</label>
            <div class="note-box">{{ detailModal.task.note || "（无详细描述）" }}</div>
            <div v-if="detailImages.length > 0 && detailModal.task.note.includes('[图片]')" class="muted">
              已自动提取描述内嵌图片，请查看下方图片画廊。
            </div>
          </div>

          <!-- 任务图片画廊 -->
          <div v-if="detailImages.length > 0" class="field">
            <label class="field-label">任务图片 ({{ detailImages.length }})</label>
            <div class="image-gallery">
              <div v-for="img in detailImages" :key="img.id" class="image-card">
                <div
                  class="image-thumb-box"
                  @click="
                    detailModal.imageDataUrls[img.id]
                      ? (lightboxImage = {
                          name: img.name,
                          url: img.url,
                          dataUrl: detailModal.imageDataUrls[img.id],
                        })
                      : openExternalUrl(img.url)
                  "
                >
                  <img
                    v-if="detailModal.imageDataUrls[img.id]"
                    :src="detailModal.imageDataUrls[img.id]"
                    :alt="img.name"
                    class="image-thumb"
                  />
                  <span v-else-if="detailModal.imageLoading[img.id]" class="muted">加载图片中...</span>
                  <span v-else class="muted" style="padding: 8px; text-align: center">
                    {{ detailModal.imageErrors[img.id] || "未能加载缩略图" }}
                  </span>
                </div>
                <div class="image-meta">
                  <div class="image-name" :title="img.name">{{ img.name }}</div>
                  <div class="row-between">
                    <span class="badge">{{ ATTACHMENT_SOURCE_LABELS[img.source] }}</span>
                    <div class="row-actions">
                      <button
                        v-if="detailModal.imageErrors[img.id]"
                        class="btn btn-sm"
                        @click="loadSingleAttachmentImage(img, detailModal.task.id)"
                      >
                        重试
                      </button>
                      <button
                        v-if="detailModal.imageDataUrls[img.id]"
                        class="btn btn-sm"
                        @click="
                          lightboxImage = {
                            name: img.name,
                            url: img.url,
                            dataUrl: detailModal.imageDataUrls[img.id],
                          }
                        "
                      >
                        放大
                      </button>
                      <button class="btn btn-sm" @click="openExternalUrl(img.url)">原图</button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <!-- 普通附件与关联链接 -->
          <div v-if="detailFilesAndLinks.length > 0" class="field">
            <label class="field-label">附件与关联链接 ({{ detailFilesAndLinks.length }})</label>
            <div class="list-stack">
              <div v-for="att in detailFilesAndLinks" :key="att.id" class="attachment-row">
                <div style="min-width: 0; flex: 1">
                  <div style="font-weight: 500; word-break: break-all">{{ att.name }}</div>
                  <div class="badge-row" style="margin-top: 2px">
                    <span class="badge">{{ ATTACHMENT_SOURCE_LABELS[att.source] }}</span>
                    <span v-if="att.size" class="muted">{{ formatBytes(att.size) }}</span>
                  </div>
                </div>
                <button class="btn btn-sm btn-primary" @click="openExternalUrl(att.url)">
                  {{ att.kind === "link" ? "打开链接" : "下载 / 查看" }}
                </button>
              </div>
            </div>
          </div>

          <!-- 任务评论 -->
          <div v-if="detailModal.comments.length > 0" class="field">
            <label class="field-label">任务评论 ({{ detailModal.comments.length }})</label>
            <div class="list-stack">
              <div v-for="c in detailModal.comments" :key="c.id" class="comment-item">
                <div class="row-between">
                  <strong>{{ c.author }}</strong>
                  <span class="muted">
                    {{ c.createdAt ? c.createdAt.slice(0, 16).replace("T", " ") : "" }}
                  </span>
                </div>
                <div style="white-space: pre-wrap; word-break: break-word">{{ c.content }}</div>
                <div v-if="c.attachments.length > 0" class="badge-row">
                  <span
                    v-for="ca in c.attachments"
                    :key="ca.id"
                    class="badge badge-info"
                    style="cursor: pointer"
                    @click="openExternalUrl(ca.url)"
                  >
                    📎 {{ ca.name }}
                  </span>
                </div>
              </div>
            </div>
          </div>

          <div v-if="detailModal.subtasks.length > 0" class="field">
            <label class="field-label">子任务 ({{ detailModal.subtasks.length }})</label>
            <div class="list-stack">
              <div
                v-for="sub in detailModal.subtasks"
                :key="sub.id"
                class="row-between"
                style="padding: 6px 8px; border: 1px solid var(--color-border-secondary, #e5e6eb); border-radius: 6px"
              >
                <span>{{ sub.content }}</span>
                <span class="badge">{{ sub.tfsName || (sub.isDone ? "已完成" : "未完成") }}</span>
              </div>
            </div>
          </div>

          <div v-if="tbStatuses.length > 0" class="accept-box">
            <div class="row-between">
              <strong>快捷修改任务状态</strong>
              <div class="row-actions">
                <select v-model="detailModal.quickStatusId" class="select" style="width: auto">
                  <option v-for="st in tbStatuses" :key="st.id" :value="st.id">
                    {{ st.name }}
                  </option>
                </select>
                <button
                  class="btn btn-sm btn-success"
                  :disabled="busy || !detailModal.quickStatusId"
                  @click="updateSingleTaskFromDetail"
                >
                  立即修改
                </button>
              </div>
            </div>
          </div>
        </div>

        <div class="dialog-footer">
          <button
            class="btn btn-sm"
            @click="toggleTaskSelection(detailModal.task.id)"
          >
            {{ selectedTaskIds.includes(detailModal.task.id) ? "取消勾选此任务" : "勾选此任务" }}
          </button>
          <button class="btn btn-sm btn-primary" @click="detailModal = null">完成</button>
        </div>
      </div>
    </div>

    <!-- 生成计划配置弹窗（单项目 / 双端 + 本地目录 + 补充内容） -->
    <div v-if="planModal" class="preview-modal" @click.self="planModal = null">
      <div class="preview-dialog">
        <div class="hub-header">
          <strong>生成计划配置（已选 {{ selectedTaskIds.length }} 条任务）</strong>
          <button class="btn btn-sm" @click="planModal = null">取消</button>
        </div>

        <div class="dialog-body">
          <div v-if="selectedTaskIds.length > 1" class="field">
            <label class="field-label">
              多任务组织方式（已选 {{ selectedTaskIds.length }} 条任务）
            </label>
            <div class="panel-card" style="max-height: 96px; overflow-y: auto; gap: 3px; padding: 6px 8px">
              <div
                v-for="t in tasks.filter((item) => selectedTaskIds.includes(item.id))"
                :key="t.id"
                class="muted"
              >
                • <span v-if="t.uniqueId">#{{ t.uniqueId }} </span>{{ t.content }}
                <span v-if="t.platformName" class="badge" style="margin-left: 4px">{{ t.platformName }}</span>
              </div>
            </div>
            <div class="radio-group">
              <label class="radio-card" :class="{ active: planModal.groupingMode === 'auto' }">
                <input v-model="planModal.groupingMode" type="radio" value="auto" />
                <div>
                  <div><strong>智能判断（推荐）</strong></div>
                  <div class="muted">由 AI 结合代码库判断，逻辑有交叉的合并为同一份计划，无关联的分别生成独立计划</div>
                </div>
              </label>
              <label class="radio-card" :class="{ active: planModal.groupingMode === 'merge' }">
                <input v-model="planModal.groupingMode" type="radio" value="merge" />
                <div>
                  <div><strong>合并为同一个计划</strong></div>
                  <div class="muted">立即将所选任务合并落盘为同一份组合计划，验收时可批量改状态</div>
                </div>
              </label>
              <label class="radio-card" :class="{ active: planModal.groupingMode === 'separate' }">
                <input v-model="planModal.groupingMode" type="radio" value="separate" />
                <div>
                  <div><strong>分别生成多个独立计划</strong></div>
                  <div class="muted">每条任务各自独立生成一份计划文件</div>
                </div>
              </label>
            </div>
            <div v-if="planModal.groupingMode === 'merge'" class="field" style="margin-top: 4px">
              <label class="field-label">合并计划标题（可选，留空自动生成）</label>
              <input
                v-model="planModal.mergedTitle"
                class="input"
                placeholder="例如：表单详情页审批历史与流程重启优化"
              />
            </div>
          </div>

          <div class="field">
            <label class="field-label">{{ selectedTaskIds.length > 1 ? "2. 选择需求范围" : "1. 选择需求范围" }}</label>
            <div v-if="planModal.scopeAutoHint" class="muted">
              {{ planModal.scopeAutoHint }}
            </div>
            <div class="radio-group">
              <label class="radio-card" :class="{ active: planModal.mode === 'single' }">
                <input v-model="planModal.mode" type="radio" value="single" />
                <div>
                  <div><strong>单项目</strong></div>
                  <div class="muted">仅针对当前项目，在所选目录的 teambitionPlan/ 生成计划</div>
                </div>
              </label>
              <label class="radio-card" :class="{ active: planModal.mode === 'dual' }">
                <input v-model="planModal.mode" type="radio" value="dual" />
                <div>
                  <div><strong>双端（PC 端 + 手机端）</strong></div>
                  <div class="muted">仅在所选目录生成一份计划并标注「双端需求」，执行时自动调用 change-application-for-multiple-projects 联动修改两端</div>
                </div>
              </label>
            </div>
          </div>

          <div class="panel-card">
            <div class="field">
              <label class="field-label">{{ selectedTaskIds.length > 1 ? "3. " : "2. " }}计划保存的目标本地项目目录（默认右上角项目，可切换或直接修改）</label>
              <select
                class="select"
                :value="settings.localProjects.some((p) => p.path === planModal.targetDir) ? planModal.targetDir : ''"
                @change="(e) => { const v = (e.target as HTMLSelectElement).value; if (v) planModal!.targetDir = v }"
              >
                <option value="">-- 从已配置项目快速选择 --</option>
                <option v-for="proj in settings.localProjects" :key="proj.id" :value="proj.path">
                  {{ proj.name }} ({{ proj.path }})
                </option>
              </select>
              <input
                v-model="planModal.targetDir"
                class="input"
                placeholder="输入目标本地项目绝对路径"
              />
            </div>

            <div v-if="planModal.mode === 'dual'" class="field">
              <label class="field-label">关联另一端参考目录（可选，仅作调研与执行参考，不会重复生成计划）</label>
              <select
                class="select"
                :value="settings.localProjects.some((p) => p.path === planModal.companionDir) ? planModal.companionDir : ''"
                @change="(e) => { const v = (e.target as HTMLSelectElement).value; if (v) planModal!.companionDir = v }"
              >
                <option value="">-- 可选：从已配置项目选择另一端 --</option>
                <option v-for="proj in settings.localProjects" :key="proj.id" :value="proj.path">
                  {{ proj.name }} ({{ proj.path }})
                </option>
              </select>
              <input
                v-model="planModal.companionDir"
                class="input"
                placeholder="可选：另一端本地项目绝对路径"
              />
            </div>
          </div>

          <div class="field">
            <label class="field-label">{{ selectedTaskIds.length > 1 ? "4. " : "3. " }}生成前补充内容（可选）</label>
            <textarea
              v-model="planModal.extraNote"
              class="textarea"
              style="min-height: 90px"
              placeholder="可补充额外业务背景、接口字段约定、样式要求、注意事项或实现偏好，生成计划时将一并纳入..."
            />
          </div>

          <div class="field">
            <label class="field-label">{{ selectedTaskIds.length > 1 ? "5. " : "4. " }}立即执行（适用简单小问题）</label>
            <label class="switch-row" :class="{ active: planModal.autoExecute }">
              <div style="flex: 1; min-width: 0">
                <div><strong>细化后立即执行（跳过人工审查）</strong></div>
                <div class="muted">
                  {{
                    planModal.autoExecute
                      ? "默认开启：AI 细化完成计划后将直接实施代码修改，自测后进入「待人工验收」（仍保留最终人工验收后再改 Teambition 状态）。"
                      : "已关闭：AI 细化计划后设为「待审查」并停下等待您确认，适合复杂或高风险需求。"
                  }}
                </div>
              </div>
              <span class="el-switch">
                <input v-model="planModal.autoExecute" type="checkbox" class="el-switch-input" />
                <span class="el-switch-track">
                  <span class="el-switch-thumb" />
                </span>
              </span>
            </label>
          </div>

          <div v-if="canSendMessage" class="field">
            <label class="field-label">{{ selectedTaskIds.length > 1 ? "6. " : "5. " }}落盘后 AI 细化方式</label>
            <select v-model="planModal.dispatchMode" class="select">
              <option value="current">写入草稿并立即在当前对话由 AI 细化（推荐）</option>
              <option value="new">写入草稿并新开后台对话细化（不打断当前对话）</option>
              <option value="draft_only">仅写入计划草稿到 teambitionPlan/，稍后再细化</option>
            </select>
          </div>
          <div v-else class="muted">
            将直接把完整任务描述、图片附件、补充说明写入目标项目 teambitionPlan/ 目录（{{ planModal.autoExecute ? "已标记细化后立即执行" : "待 AI 细化" }}）；后续可在任意项目对话侧边栏点击「AI 细化计划」{{ planModal.autoExecute ? "细化并直接执行" : "完善代码方案" }}。
          </div>
        </div>

        <div class="dialog-footer">
          <button class="btn btn-sm" @click="planModal = null">取消</button>
          <button
            class="btn btn-sm btn-primary"
            :disabled="busy"
            @click="confirmGeneratePlans"
          >
            {{
              canSendMessage && planModal.dispatchMode !== "draft_only"
                ? planModal.autoExecute
                  ? "落盘并通知 AI 细化且立即执行"
                  : "落盘并通知 AI 细化"
                : planModal.autoExecute
                  ? "写入草稿并生成立即执行口令"
                  : "一键写入计划草稿"
            }}
          </button>
        </div>
      </div>
    </div>

    <!-- 图片放大灯箱 -->
    <div v-if="lightboxImage" class="lightbox-modal" @click.self="lightboxImage = null">
      <div class="lightbox-bar">
        <strong style="word-break: break-all">{{ lightboxImage.name }}</strong>
        <div class="row-actions">
          <button class="btn btn-sm" @click="openExternalUrl(lightboxImage.url)">浏览器打开原图</button>
          <button class="btn btn-sm btn-primary" @click="lightboxImage = null">关闭</button>
        </div>
      </div>
      <img :src="lightboxImage.dataUrl" :alt="lightboxImage.name" class="lightbox-img" />
    </div>

    <!-- 内嵌计划预览弹窗（全页视图降级使用） -->
    <div v-if="previewModal" class="preview-modal" @click.self="previewModal = null">
      <div class="preview-dialog">
        <div class="hub-header">
          <strong>{{ previewModal.title }}</strong>
          <button class="btn btn-sm" @click="previewModal = null">关闭</button>
        </div>
        <pre class="preview-content">{{ previewModal.content }}</pre>
      </div>
    </div>
  </div>
</template>
