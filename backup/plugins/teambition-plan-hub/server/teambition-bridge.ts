import type {
  ConnectionTestResult,
  PlanScope,
  TaskAttachmentItem,
  TaskCommentItem,
  TeambitionProject,
  TeambitionStatus,
  TeambitionTask,
} from "./types.js"

const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".svg", ".avif"])
const ALLOWED_IMAGE_HOST_SUFFIXES = [
  ".aliyuncs.com",
  ".teambition.net",
  ".teambition.com",
  ".alicdn.com",
  ".dingtalk.com",
]
const MAX_PROXY_IMAGE_BYTES = 6 * 1024 * 1024 // 6 MiB 上限

/**
 * 解码常见 HTML 实体（如 &amp; -> &），避免提取的签名 URL 失效
 * @param raw - 原始 HTML 属性或文本
 * @returns 解码后的字符串
 */
function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
}

/**
 * 从签名 URL 或文件路径键中推断人类可读的文件名
 * @param url - 文件 URL
 * @param fallbackKey - 备用键名（如 OSS object key）
 * @returns 文件名
 */
function inferAttachmentName(url: string, fallbackKey?: string): string {
  try {
    const parsed = new URL(url)
    const disp = parsed.searchParams.get("response-content-disposition") || ""
    const utf8Match = disp.match(/filename\*=UTF-8''([^;]+)/i)
    if (utf8Match?.[1]) {
      return decodeURIComponent(utf8Match[1])
    }
    const plainMatch = disp.match(/filename="?([^";]+)"?/i)
    if (plainMatch?.[1]) {
      return decodeURIComponent(plainMatch[1])
    }
    const pathName = parsed.pathname.split("/").filter(Boolean).pop()
    if (pathName) return decodeURIComponent(pathName)
  } catch {
    // 忽略非标准 URL，继续走 fallback
  }
  if (fallbackKey) {
    const seg = fallbackKey.split("/").filter(Boolean).pop()
    if (seg) return seg
  }
  return "未命名附件"
}

/**
 * 根据文件名、MIME 类型或 URL 判断是否为图片资源
 * @param name - 文件名
 * @param mimeType - MIME 类型
 * @param url - 原始 URL
 * @returns 是否为图片
 */
function isImageFile(name: string, mimeType?: string, url?: string): boolean {
  if (mimeType && mimeType.toLowerCase().startsWith("image/")) {
    return true
  }
  const checkStr = `${name} ${url ? url.split("?")[0] : ""}`.toLowerCase()
  for (const ext of IMAGE_EXTENSIONS) {
    if (checkStr.includes(ext)) return true
  }
  return false
}

/**
 * 按文件名推断标准图片 MIME 类型
 * @param name - 文件名或 URL
 * @returns MIME 字符串
 */
function guessImageMime(name: string): string {
  const lower = name.toLowerCase()
  if (lower.includes(".jpg") || lower.includes(".jpeg")) return "image/jpeg"
  if (lower.includes(".gif")) return "image/gif"
  if (lower.includes(".webp")) return "image/webp"
  if (lower.includes(".svg")) return "image/svg+xml"
  if (lower.includes(".bmp")) return "image/bmp"
  if (lower.includes(".avif")) return "image/avif"
  return "image/png"
}

/**
 * 去除签名参数生成去重键，避免同一张图从 rtfValueToken 和 <img src> 重复提取
 * @param url - 签名 URL
 * @returns 去重用的基础路径
 */
function normalizeUrlDedupKey(url: string): string {
  try {
    const u = new URL(url)
    return `${u.origin}${u.pathname}`
  } catch {
    return url
  }
}

/** JSON-RPC 2.0 响应结构 */
interface JsonRpcResponse {
  jsonrpc?: string
  id?: string | number | null
  result?: {
    tools?: Array<{ name: string; description?: string }>
    content?: Array<{ type?: string; text?: string }>
    structuredContent?: unknown
    isError?: boolean
  }
  error?: {
    code?: number
    message?: string
    data?: unknown
  }
}

/** 查询项目列表入参 */
export interface ListProjectsParams {
  keyword?: string // 项目名称关键词
  myOnly?: boolean // 是否仅看我参与的项目
  pageSize?: number // 每页数量
  pageToken?: string // 分页游标
}

/** 查询项目任务列表入参 */
export interface QueryTasksParams {
  projectId: string // Teambition 项目 ID
  statusIds?: string[] // 过滤的工作流状态 ID 列表
  keyword?: string // 标题关键词过滤
  unfinished?: boolean // 是否仅看未完成任务
  assignedToMe?: boolean // 是否包含指派给当前用户的任务
  unassigned?: boolean // 是否包含未指定人员的任务
  page?: number // 当前页码（从 1 开始）
  pageSize?: number // 每页条数（默认 5）
  excludeTaskIds?: string[] // 需要排除的本地已存在任务 ID 集合
  hideExisting?: boolean // 是否隐藏已在本地 teambitionPlan/ 中存在的任务
}

/** 修改任务状态入参 */
export interface UpdateTaskStatusParams {
  taskId: string // Teambition 任务 ID
  targetStatusId: string // 目标工作流状态 ID
  updateNote?: string // 状态流转说明（可选）
  addComment?: string // 是否同步发表一条评论（可选）
}

/**
 * 解析优先级数值为排序权重（值越大越靠前，紧急=2 最高，高/普通/低依次递减）
 * @param priority - Teambition priority 原始数值
 * @returns 排序权重
 */
function getPriorityWeight(priority: unknown): number {
  const num = typeof priority === "number" ? priority : Number(priority)
  if (!Number.isFinite(num)) return -999
  // Teambition 中常见 priority：2=非常紧急, 1=紧急, 0=普通, -10=较低
  return num
}

/**
 * 对任务按「优先级降序 → 创建时间升序」排序
 * @param tasks - 原始任务列表
 * @returns 排序后的任务副本
 */
function sortTasksByPriorityAndCreated(tasks: TeambitionTask[]): TeambitionTask[] {
  return [...tasks].sort((a, b) => {
    const weightDiff = getPriorityWeight(b.priority) - getPriorityWeight(a.priority)
    if (weightDiff !== 0) return weightDiff
    const timeA = Date.parse(a.created || "") || 0
    const timeB = Date.parse(b.created || "") || 0
    return timeA - timeB
  })
}

/** 项目「端」自定义字段元数据 */
interface PlatformFieldMeta {
  cfId: string
  choices: Map<string, string>
}

const PLATFORM_FIELD_CACHE_TTL_MS = 5 * 60 * 1000
const PLATFORM_VALUE_PATTERN = /^(pc|pc端|电脑端|web|手机|手机端|移动端|h5|小程序|app|双端|两端|全端)$/i

/**
 * 根据「端」字段文本标签推导需求范围（single 单端 / dual 双端）
 * @param labels - 端选项文本列表
 * @returns 推导出的需求范围
 */
function inferPlatformScope(labels: string[]): PlanScope | undefined {
  if (labels.length === 0) return undefined
  const joined = labels.join(" ").toLowerCase()
  if (/双端|两端|全端|both|all/.test(joined)) {
    return "dual"
  }
  const hasPc = labels.some((l) => /pc|电脑|桌面|web/i.test(l))
  const hasMobile = labels.some((l) => /手机|移动|h5|小程序|app/i.test(l))
  if (hasPc && hasMobile) {
    return "dual"
  }
  return "single"
}

/**
 * 从 Teambition 原始任务记录中提取自定义字段「端」文本与默认范围
 * @param raw - 远端原始任务记录
 * @param fieldMeta - 项目「端」自定义字段元数据（可选）
 * @returns 提取出的端展示文本与范围
 */
function extractPlatformFromRawTask(
  raw: Record<string, unknown>,
  fieldMeta?: PlatformFieldMeta | null,
): { platformName?: string; platformScope?: PlanScope } {
  const customfields = Array.isArray(raw.customfields)
    ? (raw.customfields as Array<Record<string, unknown>>)
    : Array.isArray(raw.customFields)
      ? (raw.customFields as Array<Record<string, unknown>>)
      : []

  const extractLabels = (cf: Record<string, unknown>): string[] => {
    const rawVals = Array.isArray(cf.value) ? cf.value : cf.value ? [cf.value] : []
    const labels: string[] = []
    for (const v of rawVals) {
      if (typeof v === "string" && v.trim()) {
        labels.push(fieldMeta?.choices.get(v.trim()) || v.trim())
      } else if (v && typeof v === "object") {
        const obj = v as Record<string, unknown>
        const idStr = typeof obj.id === "string" ? obj.id.trim() : ""
        const title =
          (typeof obj.title === "string" && obj.title.trim()) ||
          (typeof obj.value === "string" && obj.value.trim()) ||
          (typeof obj.name === "string" && obj.name.trim()) ||
          (idStr ? fieldMeta?.choices.get(idStr) : "") ||
          ""
        if (title) labels.push(title)
      }
    }
    return Array.from(new Set(labels))
  }

  let matchedLabels: string[] = []
  if (fieldMeta?.cfId) {
    const matchedCf = customfields.find((cf) => String(cf.cfId ?? cf.id ?? "") === fieldMeta.cfId)
    if (matchedCf) {
      matchedLabels = extractLabels(matchedCf)
    }
  }

  // 兜底：若未传字段定义，扫描值符合常见「端」选项枚举的下拉自定义字段
  if (matchedLabels.length === 0) {
    for (const cf of customfields) {
      const labels = extractLabels(cf)
      if (labels.length > 0 && labels.every((l) => PLATFORM_VALUE_PATTERN.test(l))) {
        matchedLabels = labels
        break
      }
    }
  }

  if (matchedLabels.length === 0) {
    return {}
  }
  return {
    platformName: matchedLabels.join(" / "),
    platformScope: inferPlatformScope(matchedLabels),
  }
}

/**
 * 清洗并构造标准化的 Teambition 任务对象
 * @param raw - 远端原始任务记录
 * @param fieldMeta - 项目「端」自定义字段元数据（可选）
 * @returns 标准化任务对象
 */
function normalizeTask(
  raw: Record<string, unknown>,
  fieldMeta?: PlatformFieldMeta | null,
): TeambitionTask {
  const id = String(raw.id ?? raw.taskId ?? "")
  const priorityNum = typeof raw.priority === "number" ? raw.priority : Number(raw.priority ?? 0)
  const priorityFallbackMap: Record<number, string> = {
    2: "非常紧急",
    1: "紧急",
    0: "普通",
    [-10]: "较低",
  }
  const priorityName =
    typeof raw.priorityName === "string" && raw.priorityName
      ? raw.priorityName
      : priorityFallbackMap[priorityNum] || `优先级(${priorityNum})`
  const platform = extractPlatformFromRawTask(raw, fieldMeta)

  return {
    id,
    uniqueId: typeof raw.uniqueId === "number" ? raw.uniqueId : undefined,
    content: String(raw.content ?? ""),
    note: typeof raw.note === "string" ? raw.note : "",
    projectId: String(raw.projectId ?? ""),
    projectName: typeof raw.projectName === "string" ? raw.projectName : undefined,
    tfsId: String(raw.tfsId ?? ""),
    tfsName: typeof raw.tfsName === "string" ? raw.tfsName : undefined,
    sfcId: typeof raw.sfcId === "string" ? raw.sfcId : undefined,
    sfcName: typeof raw.sfcName === "string" ? raw.sfcName : undefined,
    priority: Number.isFinite(priorityNum) ? priorityNum : 0,
    priorityName,
    executorId: typeof raw.executorId === "string" ? raw.executorId : null,
    executorName: typeof raw.executorName === "string" ? raw.executorName : undefined,
    creatorName: typeof raw.creatorName === "string" ? raw.creatorName : undefined,
    involveMemberNames: Array.isArray(raw.involveMemberNames)
      ? raw.involveMemberNames.map(String)
      : undefined,
    tagNames: Array.isArray(raw.tagNames) ? raw.tagNames.map(String) : undefined,
    isDone: Boolean(raw.isDone),
    isArchived: Boolean(raw.isArchived),
    created: typeof raw.created === "string" ? raw.created : "",
    updated: typeof raw.updated === "string" ? raw.updated : "",
    dueDate: typeof raw.dueDate === "string" ? raw.dueDate : null,
    startDate: typeof raw.startDate === "string" ? raw.startDate : null,
    taskUrl: id ? `https://www.teambition.com/task/${id}` : "https://www.teambition.com/",
    ...(platform.platformName ? { platformName: platform.platformName } : {}),
    ...(platform.platformScope ? { platformScope: platform.platformScope } : {}),
  }
}

/**
 * Teambition 官方 MCP v2 HTTP 客户端桥接器
 */
export class TeambitionBridge {
  private requestSeq = 1
  private platformFieldCache = new Map<
    string,
    { meta: PlatformFieldMeta | null; fetchedAt: number }
  >()
  private currentUserIdCache = new Map<string, { userId: string; fetchedAt: number }>()

  /**
   * 获取指定项目的自定义字段「端」元数据（带 5 分钟内存缓存）
   */
  private async getProjectPlatformField(
    endpoint: string,
    token: string,
    projectId: string,
  ): Promise<PlatformFieldMeta | null> {
    if (!projectId) return null
    const cached = this.platformFieldCache.get(projectId)
    if (cached && Date.now() - cached.fetchedAt < PLATFORM_FIELD_CACHE_TTL_MS) {
      return cached.meta
    }
    try {
      const res = await this.callTool<{ result?: Array<Record<string, unknown>> }>(
        endpoint,
        token,
        "teambition.project.customfield-query",
        { projectId },
      )
      const fields = Array.isArray(res.result) ? res.result : []
      const target = fields.find((f) => String(f.name ?? "").trim() === "端")
      if (!target) {
        this.platformFieldCache.set(projectId, { meta: null, fetchedAt: Date.now() })
        return null
      }
      const choices = new Map<string, string>()
      const rawChoices = Array.isArray(target.choices) ? target.choices : []
      for (const ch of rawChoices) {
        if (ch && typeof ch === "object") {
          const obj = ch as Record<string, unknown>
          const cid = typeof obj.id === "string" ? obj.id.trim() : ""
          const val =
            (typeof obj.value === "string" && obj.value.trim()) ||
            (typeof obj.title === "string" && obj.title.trim()) ||
            ""
          if (cid && val) choices.set(cid, val)
        }
      }
      const meta: PlatformFieldMeta = {
        cfId: String(target.id ?? target._id ?? ""),
        choices,
      }
      this.platformFieldCache.set(projectId, { meta, fetchedAt: Date.now() })
      return meta
    } catch (err) {
      console.error("[teambition-plan-hub] 查询项目自定义字段「端」失败:", err)
      return null
    }
  }

  /**
   * 获取当前 Token 对应的 Teambition 用户 ID（仅回退过滤时按需调用，带缓存）
   */
  private async getCurrentUserId(endpoint: string, token: string): Promise<string> {
    const key = `${endpoint}|${token.slice(-12)}`
    const cached = this.currentUserIdCache.get(key)
    if (cached && Date.now() - cached.fetchedAt < PLATFORM_FIELD_CACHE_TTL_MS) {
      return cached.userId
    }
    try {
      const meData = await this.callTool<{ userId?: string }>(
        endpoint,
        token,
        "teambition.user.me",
        {},
      )
      const userId = String(meData.userId ?? "")
      this.currentUserIdCache.set(key, { userId, fetchedAt: Date.now() })
      return userId
    } catch {
      return ""
    }
  }

  /**
   * 发起底层 JSON-RPC 2.0 HTTP 请求（同时兼容 JSON 与 SSE 流响应）
   * @param endpoint - Teambition MCP v2 地址
   * @param token - 用户个人 User Token
   * @param method - JSON-RPC 方法名
   * @param params - 请求参数
   * @returns 解析后的 JSON-RPC result 字段
   */
  private async rpcRequest(
    endpoint: string,
    token: string,
    method: string,
    params: Record<string, unknown>,
  ): Promise<NonNullable<JsonRpcResponse["result"]>> {
    if (!token.trim()) {
      throw new Error("尚未配置 Teambition 个人 User Token，请先在「设置」中填入并保存。")
    }

    const reqId = this.requestSeq++
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${token.trim()}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: reqId,
        method,
        params,
      }),
    })

    const rawText = await res.text()
    if (!res.ok) {
      throw new Error(`Teambition MCP 请求失败 (HTTP ${res.status}): ${rawText.slice(0, 300)}`)
    }

    const contentType = res.headers.get("content-type") || ""
    let payload: JsonRpcResponse | null = null

    if (contentType.includes("text/event-stream") || rawText.trimStart().startsWith("event:") || rawText.trimStart().startsWith("data:")) {
      const lines = rawText.split(/\r?\n/)
      for (const line of lines) {
        if (!line.startsWith("data:")) continue
        const jsonPart = line.slice(5).trim()
        if (!jsonPart || jsonPart === "[DONE]") continue
        try {
          const parsed = JSON.parse(jsonPart) as JsonRpcResponse
          if (parsed.id === reqId || parsed.result || parsed.error) {
            payload = parsed
          }
        } catch {
          // 忽略非 JSON 心跳数据行
        }
      }
    } else {
      payload = JSON.parse(rawText) as JsonRpcResponse
    }

    if (!payload) {
      throw new Error(`无法解析 Teambition MCP 响应: ${rawText.slice(0, 200)}`)
    }
    if (payload.error) {
      throw new Error(
        `Teambition MCP 错误 [${payload.error.code ?? "UNKNOWN"}]: ${payload.error.message ?? "未知错误"}`,
      )
    }
    if (!payload.result) {
      throw new Error("Teambition MCP 返回了空的 result 对象")
    }
    return payload.result
  }

  /**
   * 调用指定的远端 Teambition MCP 工具并解包结果数据
   * @param endpoint - MCP 服务地址
   * @param token - User Token
   * @param toolName - 远端工具名称（如 teambition.project.query）
   * @param args - 工具入参
   * @returns 解包后的结构化数据对象
   */
  public async callTool<T = Record<string, unknown>>(
    endpoint: string,
    token: string,
    toolName: string,
    args: Record<string, unknown> = {},
  ): Promise<T> {
    const result = await this.rpcRequest(endpoint, token, "tools/call", {
      name: toolName,
      arguments: args,
    })

    if (result.isError) {
      const msg = result.content?.[0]?.text || JSON.stringify(result.structuredContent || result)
      throw new Error(`工具 ${toolName} 执行失败: ${msg}`)
    }

    if (result.structuredContent !== undefined && result.structuredContent !== null) {
      return result.structuredContent as T
    }

    const text = result.content?.[0]?.text
    if (typeof text === "string" && text.trim()) {
      try {
        return JSON.parse(text) as T
      } catch {
        return { text } as unknown as T
      }
    }
    return {} as T
  }

  /**
   * 测试当前 User Token 的连通性，并返回用户身份及可用工具数量
   * @param endpoint - MCP 服务地址
   * @param token - User Token
   * @returns 连通性测试结果
   */
  public async testConnection(endpoint: string, token: string): Promise<ConnectionTestResult> {
    try {
      const [meData, listRes] = await Promise.all([
        this.callTool<{ userId?: string; orgId?: string; name?: string }>(
          endpoint,
          token,
          "teambition.user.me",
          {},
        ),
        this.rpcRequest(endpoint, token, "tools/list", {}),
      ])
      const tools = Array.isArray(listRes.tools) ? listRes.tools : []
      return {
        ok: true,
        user: {
          userId: String(meData.userId ?? ""),
          orgId: String(meData.orgId ?? ""),
          name: String(meData.name ?? ""),
        },
        toolCount: tools.length,
        sampleTools: tools.slice(0, 12).map((t) => t.name),
      }
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }

  /**
   * 列出当前用户可见的 Teambition 项目
   * @param endpoint - MCP 服务地址
   * @param token - User Token
   * @param params - 筛选与分页条件
   * @returns 项目列表与下一页游标
   */
  public async listProjects(
    endpoint: string,
    token: string,
    params: ListProjectsParams = {},
  ): Promise<{ projects: TeambitionProject[]; nextPageToken: string }> {
    const keyword = params.keyword?.trim() || ""
    const pageSize = params.pageSize ?? 50
    const args: Record<string, unknown> = {
      pageSize,
    }
    if (params.pageToken) {
      args.pageToken = params.pageToken
    }
    if (keyword) {
      const escaped = keyword.replace(/\\/g, "\\\\").replace(/"/g, '\\"')
      args.tql = `name ~ "${escaped}" ORDER BY updated DESC`
    } else {
      args.my = params.myOnly !== false
      args.sort = "updated:desc"
    }

    const res = await this.callTool<{
      result?: Array<Record<string, unknown>>
      nextPageToken?: string
    }>(endpoint, token, "teambition.project.query", args)

    const rawList = Array.isArray(res.result) ? res.result : []
    const projects: TeambitionProject[] = rawList
      .filter((item) => !item.isArchived)
      .map((item) => ({
        id: String(item.id ?? ""),
        name: String(item.name ?? ""),
        description: typeof item.description === "string" ? item.description : "",
        organizationId: String(item.organizationId ?? ""),
        isArchived: Boolean(item.isArchived),
        isSuspended: Boolean(item.isSuspended),
        uniqueIdPrefix: typeof item.uniqueIdPrefix === "string" ? item.uniqueIdPrefix : "",
        created: typeof item.created === "string" ? item.created : "",
        updated: typeof item.updated === "string" ? item.updated : "",
      }))

    return {
      projects,
      nextPageToken: typeof res.nextPageToken === "string" ? res.nextPageToken : "",
    }
  }

  /**
   * 查询指定项目的全部有效工作流状态
   * @param endpoint - MCP 服务地址
   * @param token - User Token
   * @param projectId - Teambition 项目 ID
   * @returns 按 pos 升序排列的工作流状态数组
   */
  public async listProjectStatuses(
    endpoint: string,
    token: string,
    projectId: string,
  ): Promise<TeambitionStatus[]> {
    const res = await this.callTool<{ result?: Array<Record<string, unknown>> }>(
      endpoint,
      token,
      "teambition.project.tfs-query",
      { projectId },
    )
    const rawList = Array.isArray(res.result) ? res.result : []
    return rawList
      .filter((item) => !item.isDeleted)
      .map((item) => ({
        id: String(item.id ?? ""),
        name: String(item.name ?? ""),
        kind: String(item.kind ?? "unset"),
        taskflowId: String(item.taskflowId ?? ""),
        taskflowName: typeof item.taskflowName === "string" ? item.taskflowName : undefined,
        pos: typeof item.pos === "number" ? item.pos : 0,
        rejectStatusIds: Array.isArray(item.rejectStatusIds)
          ? item.rejectStatusIds.map(String)
          : [],
        isDeleted: Boolean(item.isDeleted),
      }))
      .sort((a, b) => a.pos - b.pos)
  }

  /**
   * 拉取并筛选指定项目任务（单选状态时优先用 TQL 精确查询含已完成任务，默认每页 10 条）
   * @param endpoint - MCP 服务地址
   * @param token - User Token
   * @param params - 筛选与分页参数
   * @returns 当前页任务、总匹配数与过滤详情
   */
  public async queryProjectTasks(
    endpoint: string,
    token: string,
    params: QueryTasksParams,
  ): Promise<{
    tasks: TeambitionTask[]
    totalMatched: number
    page: number
    pageSize: number
    hasMore: boolean
    scannedCount: number
  }> {
    const page = Math.max(1, params.page ?? 1)
    const pageSize = Math.max(1, Math.min(50, params.pageSize ?? 10))
    const unfinished = params.unfinished !== false
    const assignedToMe = Boolean(params.assignedToMe)
    const unassigned = Boolean(params.unassigned)
    const statusIds = (params.statusIds || []).filter(Boolean)
    const statusIdSet = new Set(statusIds)
    const keyword = (params.keyword || "").trim().toLowerCase()
    const excludeSet = new Set((params.excludeTaskIds || []).filter(Boolean))

    const platformFieldMeta = await this.getProjectPlatformField(endpoint, token, params.projectId)

    // 构造执行人 TQL 条件（支持：仅看我 + 未指定人员 并集 / 单选 / 不限）
    let execTqlClause = ""
    if (assignedToMe && unassigned) {
      execTqlClause = "(executorId = me() OR executorId = null)"
    } else if (assignedToMe) {
      execTqlClause = "executorId = me()"
    } else if (unassigned) {
      execTqlClause = "executorId = null"
    }

    // 分页拉取项目内任务：当单选某状态或需要查「未指定人员」时优先用 TQL 精确查询
    const collected: TeambitionTask[] = []
    let nextPageToken = ""
    const maxPages = 5
    const tqlParts: string[] = []
    if (statusIds.length === 1) {
      const escapedStatus = statusIds[0].replace(/\\/g, "\\\\").replace(/"/g, '\\"')
      tqlParts.push(`tfsId = "${escapedStatus}"`)
    } else if (unassigned && unfinished) {
      tqlParts.push("isDone = false")
    }
    if (execTqlClause) {
      tqlParts.push(execTqlClause)
    }

    let useTql = statusIds.length === 1 || unassigned
    let usedFallback = false

    for (let round = 0; round < maxPages; round += 1) {
      let args: Record<string, unknown>
      if (useTql && tqlParts.length > 0) {
        args = {
          projectId: params.projectId,
          tql: tqlParts.join(" AND "),
          pageSize: 50,
          enrichFields: "all",
        }
      } else {
        args = {
          projectId: params.projectId,
          unfinished,
          assignedToMe: assignedToMe && !unassigned,
          pageSize: 50,
          enrichFields: "all",
        }
      }
      if (nextPageToken) {
        args.pageToken = nextPageToken
      }

      let res: { result?: Array<Record<string, unknown>>; nextPageToken?: string }
      try {
        res = await this.callTool<{
          result?: Array<Record<string, unknown>>
          nextPageToken?: string
        }>(endpoint, token, "teambition.project.task-query", args)
      } catch (err) {
        if (useTql && round === 0) {
          // 若 TQL 语法不被该租户/项目支持，自动回退常规参数拉取并在本地精确过滤
          console.error("[teambition-plan-hub] TQL 查询失败，回退常规查询:", err)
          useTql = false
          usedFallback = true
          nextPageToken = ""
          res = await this.callTool<{
            result?: Array<Record<string, unknown>>
            nextPageToken?: string
          }>(endpoint, token, "teambition.project.task-query", {
            projectId: params.projectId,
            unfinished,
            assignedToMe: assignedToMe && !unassigned,
            pageSize: 50,
            enrichFields: "all",
          })
        } else {
          throw err
        }
      }

      const items = Array.isArray(res.result) ? res.result : []
      for (const raw of items) {
        if (!raw.isArchived) {
          collected.push(normalizeTask(raw, platformFieldMeta))
        }
      }
      nextPageToken = typeof res.nextPageToken === "string" ? res.nextPageToken : ""
      if (!nextPageToken || items.length === 0) break
    }

    const needLocalExecFilter = usedFallback && (assignedToMe || unassigned)
    const myUserId = needLocalExecFilter ? await this.getCurrentUserId(endpoint, token) : ""

    // 过滤状态、执行人（回退时）、关键词及是否隐藏本地已存在计划
    const filtered = collected.filter((task) => {
      if (statusIdSet.size > 0 && !statusIdSet.has(task.tfsId)) {
        return false
      }
      if (needLocalExecFilter) {
        const isMine = assignedToMe && Boolean(myUserId) && task.executorId === myUserId
        const isUnassigned = unassigned && !task.executorId
        if (!isMine && !isUnassigned) return false
      }
      if (keyword) {
        const haystack = `${task.content} ${task.note} ${task.uniqueId ?? ""}`.toLowerCase()
        if (!haystack.includes(keyword)) return false
      }
      if (params.hideExisting && excludeSet.has(task.id)) {
        return false
      }
      return true
    })

    const sorted = sortTasksByPriorityAndCreated(filtered)
    const start = (page - 1) * pageSize
    const pageItems = sorted.slice(start, start + pageSize)

    return {
      tasks: pageItems,
      totalMatched: sorted.length,
      page,
      pageSize,
      hasMore: start + pageSize < sorted.length,
      scannedCount: collected.length,
    }
  }

  /**
   * 按 taskId 查询单条任务的完整详情
   * @param endpoint - MCP 服务地址
   * @param token - User Token
   * @param taskId - Teambition 任务 ID
   * @returns 标准化后的任务详情
   */
  public async getTaskDetail(
    endpoint: string,
    token: string,
    taskId: string,
  ): Promise<TeambitionTask> {
    const res = await this.callTool<{
      result?: Array<Record<string, unknown>> | Record<string, unknown>
    }>(endpoint, token, "teambition.task.query", {
      taskId,
      enrichFields: "all",
    })

    let target: Record<string, unknown> | undefined
    if (Array.isArray(res.result)) {
      target = res.result.find((item) => String(item.id ?? item.taskId) === taskId) || res.result[0]
    } else if (res.result && typeof res.result === "object") {
      target = res.result
    } else if ((res as Record<string, unknown>).id || (res as Record<string, unknown>).taskId) {
      target = res as Record<string, unknown>
    }

    if (!target) {
      throw new Error(`未找到任务 ${taskId} 的详情数据`)
    }
    const targetProjectId = String(target.projectId ?? "")
    const platformFieldMeta = targetProjectId
      ? await this.getProjectPlatformField(endpoint, token, targetProjectId)
      : null
    return normalizeTask(target, platformFieldMeta)
  }

  /**
   * 获取指定任务当前可流转的工作流状态列表
   * @param endpoint - MCP 服务地址
   * @param token - User Token
   * @param taskId - Teambition 任务 ID
   * @param projectId - 项目 ID（可选，用于兜底查询）
   * @returns 当前状态与可流转状态列表
   */
  public async getAvailableTaskStatuses(
    endpoint: string,
    token: string,
    taskId: string,
    projectId?: string,
  ): Promise<{ currentStatus: TeambitionStatus | null; availableStatuses: TeambitionStatus[] }> {
    try {
      const res = await this.callTool<{
        currentStatus?: Record<string, unknown>
        result?: Array<Record<string, unknown>>
      }>(endpoint, token, "teambition.task.tfs-available", { taskId })

      const currentStatus = res.currentStatus
        ? {
            id: String(res.currentStatus.id ?? ""),
            name: String(res.currentStatus.name ?? ""),
            kind: String(res.currentStatus.kind ?? "unset"),
            taskflowId: String(res.currentStatus.taskflowId ?? ""),
            pos: typeof res.currentStatus.pos === "number" ? res.currentStatus.pos : 0,
            rejectStatusIds: [],
            isDeleted: false,
          }
        : null

      const list = (Array.isArray(res.result) ? res.result : [])
        .filter((item) => !item.isDeleted)
        .map((item) => ({
          id: String(item.id ?? ""),
          name: String(item.name ?? ""),
          kind: String(item.kind ?? "unset"),
          taskflowId: String(item.taskflowId ?? ""),
          pos: typeof item.pos === "number" ? item.pos : 0,
          rejectStatusIds: [],
          isDeleted: false,
        }))
        .sort((a, b) => a.pos - b.pos)

      if (list.length > 0) {
        return { currentStatus, availableStatuses: list }
      }
    } catch (err) {
      console.error("[teambition-plan-hub] tfs-available 查询失败，尝试回退项目工作流:", err)
    }

    // 回退方案：查询任务详情拿到 projectId 与 tfsId，再拉项目工作流状态列表
    const detail = await this.getTaskDetail(endpoint, token, taskId)
    const resolvedProjectId = projectId || detail.projectId
    const allStatuses = await this.listProjectStatuses(endpoint, token, resolvedProjectId)
    const current = allStatuses.find((s) => s.id === detail.tfsId) || null
    const sameFlow = current
      ? allStatuses.filter((s) => s.taskflowId === current.taskflowId && s.id !== current.id)
      : allStatuses
    return {
      currentStatus: current,
      availableStatuses: sameFlow,
    }
  }

  /**
   * 修改 Teambition 任务工作流状态，并立即回查校验状态是否已生效
   * @param endpoint - MCP 服务地址
   * @param token - User Token
   * @param params - 状态修改参数
   * @returns 更新后的最新任务详情
   */
  public async updateTaskStatus(
    endpoint: string,
    token: string,
    params: UpdateTaskStatusParams,
  ): Promise<{ updatedTask: TeambitionTask; commentPosted: boolean; commentError?: string }> {
    const args: Record<string, unknown> = {
      taskId: params.taskId,
      taskflowstatusId: params.targetStatusId,
    }
    if (params.updateNote && params.updateNote.trim()) {
      args.tfsUpdateNote = params.updateNote.trim()
    }

    await this.callTool(endpoint, token, "teambition.task.update-status", args)

    // 强制回查校验，确保远端状态确实流转到目标状态
    const latestTask = await this.getTaskDetail(endpoint, token, params.taskId)
    if (latestTask.tfsId !== params.targetStatusId) {
      throw new Error(
        `远端回查校验未通过：预期状态 ID 为 ${params.targetStatusId}，实际仍为 ${latestTask.tfsName || latestTask.tfsId}`,
      )
    }

    let commentPosted = false
    let commentError: string | undefined
    if (params.addComment && params.addComment.trim()) {
      try {
        await this.callTool(endpoint, token, "teambition.task.comment", {
          taskId: params.taskId,
          content: params.addComment.trim(),
          renderMode: "markdown",
        })
        commentPosted = true
      } catch (err) {
        commentError = err instanceof Error ? err.message : String(err)
      }
    }

    return { updatedTask: latestTask, commentPosted, commentError }
  }

  /**
   * 获取任务完整详情、备注图片/附件、评论与子任务列表（用于面板「查看详情」与智能体生成计划）
   * @param endpoint - MCP 服务地址
   * @param token - User Token
   * @param taskId - Teambition 任务 ID
   * @returns 主任务详情、子任务数组、图片与附件列表及评论列表
   */
  public async getTaskFullDetail(
    endpoint: string,
    token: string,
    taskId: string,
  ): Promise<{
    task: TeambitionTask
    subtasks: TeambitionTask[]
    attachments: TaskAttachmentItem[]
    comments: TaskCommentItem[]
  }> {
    const task = await this.getTaskDetail(endpoint, token, taskId)

    const [subRes, htmlRes, activityRes, linkRes] = await Promise.allSettled([
      this.callTool<{ result?: Array<Record<string, unknown>> }>(
        endpoint,
        token,
        "teambition.task.query",
        { parentTaskId: taskId, enrichFields: "all" },
      ),
      this.callTool<{ result?: Array<Record<string, unknown>> }>(
        endpoint,
        token,
        "teambition.task.html-show",
        { taskId, note: true },
      ),
      this.callTool<{ result?: Array<Record<string, unknown>> }>(
        endpoint,
        token,
        "teambition.task.activity",
        {
          taskId,
          actions: "comment",
          includeFileDetails: true,
          includeRtfHtml: true,
          pageSize: 20,
        },
      ),
      this.callTool<{ result?: Array<Record<string, unknown>> }>(
        endpoint,
        token,
        "teambition.task.objectlink-query",
        { taskId },
      ),
    ])

    // 1. 子任务
    let subtasks: TeambitionTask[] = []
    if (subRes.status === "fulfilled") {
      const rawSubs = Array.isArray(subRes.value.result) ? subRes.value.result : []
      subtasks = rawSubs.filter((item) => !item.isArchived).map((item) => normalizeTask(item))
    }

    const attachments: TaskAttachmentItem[] = []
    const seenUrls = new Set<string>()
    let attSeq = 1
    const pushAttachment = (item: Omit<TaskAttachmentItem, "id">) => {
      const cleanUrl = decodeHtmlEntities(item.url).trim()
      if (!cleanUrl) return
      const dedupKey = normalizeUrlDedupKey(cleanUrl)
      if (seenUrls.has(dedupKey)) return
      seenUrls.add(dedupKey)
      attachments.push({
        ...item,
        id: `att-${attSeq++}`,
        url: cleanUrl,
      })
    }

    // 2. 备注富文本中的图片与附件
    if (htmlRes.status === "fulfilled") {
      const first = Array.isArray(htmlRes.value.result) ? htmlRes.value.result[0] : undefined
      if (first && typeof first === "object") {
        // 优先解析 rtfValueToken.attachments（服务端最新签名 URL）
        if (typeof first.rtfValueToken === "string" && first.rtfValueToken.trim()) {
          try {
            const parsedToken = JSON.parse(first.rtfValueToken) as {
              attachments?: Record<string, string>
            }
            if (parsedToken.attachments && typeof parsedToken.attachments === "object") {
              for (const [key, signedUrl] of Object.entries(parsedToken.attachments)) {
                if (typeof signedUrl !== "string" || !signedUrl) continue
                const name = inferAttachmentName(signedUrl, key)
                pushAttachment({
                  name,
                  url: signedUrl,
                  kind: isImageFile(name, undefined, signedUrl) ? "image" : "file",
                  source: "note",
                })
              }
            }
          } catch (err) {
            console.error("[teambition-plan-hub] 解析 rtfValueToken 失败:", err)
          }
        }
        // 兜底从渲染后的 HTML 提取 <img src="...">
        if (typeof first.html === "string" && first.html) {
          const imgRegex = /<img[^>]+src="([^"]+)"/gi
          let match: RegExpExecArray | null
          while ((match = imgRegex.exec(first.html)) !== null) {
            const url = decodeHtmlEntities(match[1])
            const name = inferAttachmentName(url)
            pushAttachment({
              name,
              url,
              kind: "image",
              source: "note",
            })
          }
        }
      }
    }

    // 3. 任务评论及评论中的附件/图片
    const comments: TaskCommentItem[] = []
    if (activityRes.status === "fulfilled") {
      const actList = Array.isArray(activityRes.value.result) ? activityRes.value.result : []
      for (const act of actList) {
        if (act.action !== "comment") continue
        const parsed =
          act.parsedContent && typeof act.parsedContent === "object"
            ? (act.parsedContent as Record<string, unknown>)
            : {}
        const commentText =
          (typeof parsed.comment === "string" && parsed.comment) ||
          (typeof parsed.content === "string" && parsed.content) ||
          (typeof act.message === "string" && act.message) ||
          ""
        const author =
          (typeof act.creatorName === "string" && act.creatorName) ||
          (typeof act.message === "string" ? act.message.split(" ")[0] : "") ||
          "成员"

        const commentAtts: TaskAttachmentItem[] = []
        const rawFiles = Array.isArray(act.fileDetails)
          ? act.fileDetails
          : Array.isArray(parsed.files)
            ? parsed.files
            : []
        for (const f of rawFiles) {
          if (!f || typeof f !== "object") continue
          const fileObj = f as Record<string, unknown>
          const fileUrl =
            (typeof fileObj.downloadUrl === "string" && fileObj.downloadUrl) ||
            (typeof fileObj.url === "string" && fileObj.url) ||
            (typeof fileObj.thumbnail === "string" && fileObj.thumbnail) ||
            ""
          if (!fileUrl) continue
          const name =
            (typeof fileObj.fileName === "string" && fileObj.fileName) ||
            (typeof fileObj.name === "string" && fileObj.name) ||
            inferAttachmentName(fileUrl)
          const mimeType = typeof fileObj.fileType === "string" ? fileObj.fileType : undefined
          const size = typeof fileObj.fileSize === "number" ? fileObj.fileSize : undefined
          const kind = isImageFile(name, mimeType, fileUrl) ? "image" : "file"
          const attItem: TaskAttachmentItem = {
            id: `att-c-${attSeq++}`,
            name,
            url: decodeHtmlEntities(fileUrl),
            kind,
            source: "comment",
            size,
            mimeType,
          }
          commentAtts.push(attItem)
          pushAttachment({ name, url: fileUrl, kind, source: "comment", size, mimeType })
        }

        // 若评论自带富文本 HTML，也提取其中的图片
        if (typeof act.rtfHtml === "string" && act.rtfHtml) {
          const imgRegex = /<img[^>]+src="([^"]+)"/gi
          let m: RegExpExecArray | null
          while ((m = imgRegex.exec(act.rtfHtml)) !== null) {
            const url = decodeHtmlEntities(m[1])
            const name = inferAttachmentName(url)
            commentAtts.push({
              id: `att-c-${attSeq++}`,
              name,
              url,
              kind: "image",
              source: "comment",
            })
            pushAttachment({ name, url, kind: "image", source: "comment" })
          }
        }

        comments.push({
          id: String(act.id ?? `comment-${comments.length + 1}`),
          author,
          content: commentText,
          createdAt: typeof act.createTime === "string" ? act.createTime : "",
          attachments: commentAtts,
        })
      }
    }

    // 4. 任务关联链接
    if (linkRes.status === "fulfilled") {
      const links = Array.isArray(linkRes.value.result) ? linkRes.value.result : []
      for (const link of links) {
        if (!link || typeof link !== "object") continue
        const obj = link as Record<string, unknown>
        const url =
          (typeof obj.url === "string" && obj.url) ||
          (typeof obj.link === "string" && obj.link) ||
          ""
        if (!url) continue
        const name =
          (typeof obj.title === "string" && obj.title) ||
          (typeof obj.name === "string" && obj.name) ||
          inferAttachmentName(url)
        pushAttachment({
          name,
          url,
          kind: isImageFile(name, undefined, url) ? "image" : "link",
          source: "objectlink",
        })
      }
    }

    return { task, subtasks, attachments, comments }
  }

  /**
   * 安全代理下载 Teambition/OSS 图片并转换为 Base64 Data URL（绕开 MCP App 默认严格 CSP 外链限制）
   * @param rawUrl - 原始带签名的图片 URL
   * @returns Base64 Data URL、MIME 类型与字节大小
   */
  public async fetchImageAsDataUrl(
    rawUrl: string,
  ): Promise<{ dataUrl: string; mimeType: string; byteLength: number }> {
    let parsed: URL
    try {
      parsed = new URL(rawUrl.trim())
    } catch {
      throw new Error("无效的图片地址")
    }

    if (parsed.protocol !== "https:") {
      throw new Error("安全校验拒绝：仅允许通过 HTTPS 加载远端图片")
    }

    const host = parsed.hostname.toLowerCase()
    const allowed = ALLOWED_IMAGE_HOST_SUFFIXES.some(
      (suffix) => host === suffix.slice(1) || host.endsWith(suffix),
    )
    if (!allowed) {
      throw new Error(`安全校验拒绝：不允许代理外部域名 ${host}`)
    }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 15000)
    try {
      const res = await fetch(parsed.toString(), { signal: controller.signal })
      if (!res.ok) {
        throw new Error(`下载图片失败 (HTTP ${res.status})`)
      }
      const rawMime = (res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase()
      const mimeType = rawMime.startsWith("image/")
        ? rawMime
        : guessImageMime(inferAttachmentName(parsed.toString()))
      const contentLen = Number(res.headers.get("content-length") || 0)
      if (contentLen > MAX_PROXY_IMAGE_BYTES) {
        throw new Error("图片体积超过 6 MB，请点击「浏览器打开」查看原图")
      }
      const buf = Buffer.from(await res.arrayBuffer())
      if (buf.byteLength > MAX_PROXY_IMAGE_BYTES) {
        throw new Error("图片体积超过 6 MB，请点击「浏览器打开」查看原图")
      }
      return {
        dataUrl: `data:${mimeType};base64,${buf.toString("base64")}`,
        mimeType,
        byteLength: buf.byteLength,
      }
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * 批量修改多条任务的工作流状态，逐条回查校验并汇总成功/失败结果
   * @param endpoint - MCP 服务地址
   * @param token - User Token
   * @param params - 批量更新参数（taskIds、目标状态 ID、可选流转备注）
   * @returns 批量更新统计与单条失败明细
   */
  public async batchUpdateTaskStatus(
    endpoint: string,
    token: string,
    params: {
      taskIds: string[]
      targetStatusId: string
      updateNote?: string
    },
  ): Promise<{
    total: number
    succeededIds: string[]
    failedItems: Array<{ taskId: string; error: string }>
  }> {
    const uniqueIds = Array.from(new Set(params.taskIds.map((id) => id.trim()).filter(Boolean)))
    const succeededIds: string[] = []
    const failedItems: Array<{ taskId: string; error: string }> = []

    for (const taskId of uniqueIds) {
      try {
        await this.updateTaskStatus(endpoint, token, {
          taskId,
          targetStatusId: params.targetStatusId,
          updateNote: params.updateNote,
        })
        succeededIds.push(taskId)
      } catch (err) {
        failedItems.push({
          taskId,
          error: err instanceof Error ? err.message : String(err),
        })
      }
    }

    return {
      total: uniqueIds.length,
      succeededIds,
      failedItems,
    }
  }
}
