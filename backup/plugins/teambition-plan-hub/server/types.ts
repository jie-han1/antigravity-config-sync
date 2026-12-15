/**
 * 计划状态枚举
 * - draft: 已落盘任务草稿，待 AI 结合代码库细化计划
 * - pending_review: 待人工审查
 * - approved: 已审查批准，待执行
 * - in_progress: 智能体正在执行中
 * - pending_acceptance: 已实施并自测，等待人工验收
 * - rejected: 人工打回待调整
 */
export type PlanStatus =
  | "draft"
  | "pending_review"
  | "approved"
  | "in_progress"
  | "pending_acceptance"
  | "rejected"

/**
 * 计划需求范围
 * - single: 单项目需求
 * - dual: 双端需求（PC 端 + 手机端，仅在当前项目保留一份计划，执行时调用多项目联动技能）
 */
export type PlanScope = "single" | "dual"

/** 本地业务项目配置项 */
export interface LocalProjectItem {
  id: string // 项目唯一标识
  name: string // 项目展示名称
  path: string // 项目根目录绝对路径
  exists?: boolean // 仅展示用：当前本地目录是否存在
}

/** 插件持久化配置结构 */
export interface PluginConfig {
  teambitionToken: string // Teambition 个人 User Token
  teambitionEndpoint: string // Teambition MCP v2 服务地址
  localProjects: LocalProjectItem[] // 已配置的本地项目列表
  /** Teambition 项目 ID 到本地项目目录路径的绑定映射 */
  projectBindings: Record<string, string>
  defaultPageSize: number // 任务列表默认每页条数
  defaultStatusNames: string[] // 默认筛选的工作流状态名称
}

/** 返回给 UI 的脱敏配置结构 */
export interface MaskedPluginSettings {
  hasToken: boolean // 是否已配置 Token
  tokenPreview: string // 脱敏后的 Token 预览
  teambitionEndpoint: string // Teambition MCP v2 服务地址
  localProjects: LocalProjectItem[] // 已配置的本地项目列表
  projectBindings: Record<string, string> // 项目绑定映射
  defaultPageSize: number // 默认每页条数
  defaultStatusNames: string[] // 默认筛选状态名称
}

/** Teambition 项目简要信息 */
export interface TeambitionProject {
  id: string // 项目 ID
  name: string // 项目名称
  description: string // 项目描述
  organizationId: string // 企业 ID
  isArchived: boolean // 是否已归档
  isSuspended: boolean // 是否已暂停
  uniqueIdPrefix: string // 任务编号前缀
  created: string // 创建时间
  updated: string // 更新时间
}

/** Teambition 工作流状态信息 */
export interface TeambitionStatus {
  id: string // 工作流状态 ID（tfsId）
  name: string // 状态名称
  kind: string // 状态阶段类型（start / unset / end）
  taskflowId: string // 所属工作流 ID
  taskflowName?: string // 所属工作流名称
  pos: number // 排序位置
  rejectStatusIds: string[] // 禁止流转到的目标状态 ID 列表
  isDeleted: boolean // 是否已删除
}

/** Teambition 任务基础与扩展字段 */
export interface TeambitionTask {
  id: string // 任务 ID
  uniqueId?: number // 任务数字编号
  content: string // 任务标题
  note: string // 任务描述（富文本或纯文本）
  projectId: string // 所属项目 ID
  projectName?: string // 所属项目名称
  tfsId: string // 当前工作流状态 ID
  tfsName?: string // 当前工作流状态名称
  sfcId?: string // 任务类型 ID
  sfcName?: string // 任务类型名称
  priority: number // 优先级数值
  priorityName?: string // 优先级名称
  executorId: string | null // 执行人 ID
  executorName?: string // 执行人名称
  creatorName?: string // 创建人名称
  involveMemberNames?: string[] // 参与人名称列表
  tagNames?: string[] // 标签名称列表
  isDone: boolean // 是否已完成
  isArchived: boolean // 是否已归档
  created: string // 创建时间
  updated: string // 更新时间
  dueDate: string | null // 截止时间
  startDate: string | null // 开始时间
  taskUrl: string // Teambition 任务网页链接
  platformName?: string // 自定义字段「端」展示文本（如 PC / 手机端 / 双端）
  platformScope?: PlanScope // 由「端」推导的默认需求范围（single 单端 / dual 双端）
  hasLocalPlan?: boolean // 是否在当前目标项目 teambitionPlan/ 中已存在计划
  localPlanStatus?: PlanStatus // 若存在本地计划，其当前计划状态
  localPlanPath?: string // 若存在本地计划，对应的文件绝对路径
}

/** 合并计划中关联的单条 Teambition 任务摘要 */
export interface PlanRelatedTask {
  taskId: string // Teambition 任务 ID
  uniqueId?: number // 任务数字编号
  title: string // 任务标题
  taskUrl: string // Teambition 任务链接
  tbStatusId?: string // 原工作流状态 ID
  tbStatusName?: string // 原工作流状态名称
  priority?: string // 优先级文本
  executor?: string // 执行人姓名
}

/** 本地计划文件条目 */
export interface LocalPlanItem {
  taskId: string // 主关联 Teambition 任务 ID
  taskIds?: string[] // 该计划覆盖的全部 Teambition 任务 ID（合并计划包含多条）
  relatedTasks?: PlanRelatedTask[] // 合并计划中各关联任务的摘要列表
  projectId: string // 关联的 Teambition 项目 ID
  projectName: string // 关联的 Teambition 项目名称
  title: string // 任务标题
  taskUrl: string // Teambition 任务链接
  tbStatusId: string // 拉取/最近一次已知的 Teambition 状态 ID
  tbStatusName: string // 拉取/最近一次已知的 Teambition 状态名称
  priority: string // 优先级显示文本
  executor: string // 执行人姓名
  planStatus: PlanStatus // 本地计划状态
  scope?: PlanScope // 需求范围（single 单项目 / dual 双端需求）
  companionProjectPath?: string // 双端需求时关联的另一端参考项目路径
  autoExecute?: boolean // 是否允许 AI 细化计划后跳过人工审查直接执行
  createdAt: string // 计划创建时间
  updatedAt: string // 计划最近更新时间
  fileName: string // 计划文件名
  filePath: string // 计划文件绝对路径
}

/** 创建或保存本地计划的入参 */
export interface SavePlanInput {
  projectPath: string // 目标本地项目绝对路径
  taskId: string // 主关联 Teambition 任务 ID
  taskIds?: string[] // 合并计划覆盖的全部 Teambition 任务 ID（可选，自动包含 taskId）
  relatedTasks?: PlanRelatedTask[] // 合并计划关联的任务摘要列表（可选）
  projectId: string // Teambition 项目 ID
  projectName: string // Teambition 项目名称
  title: string // 任务/计划标题
  tbStatusId: string // Teambition 工作流状态 ID
  tbStatusName: string // Teambition 工作流状态名称
  priority: string // 优先级文本
  executor: string // 执行人姓名
  planStatus?: PlanStatus // 计划状态，默认 pending_review
  scope?: PlanScope // 需求范围，默认 single
  companionProjectPath?: string // 双端需求时关联的另一端参考项目路径
  autoExecute?: boolean // 是否允许 AI 细化计划后跳过人工审查直接执行
  bodyMarkdown: string // 计划正文 Markdown（不含 Frontmatter）
}

/** Teambition 连通性测试结果 */
export interface ConnectionTestResult {
  ok: boolean // 是否连通
  user?: {
    userId: string // 用户 ID
    orgId: string // 企业 ID
    name: string // 用户姓名
  }
  toolCount?: number // 远端发现的 MCP 工具总数
  sampleTools?: string[] // 部分工具名列表
  error?: string // 错误描述
}

/** 任务图片、附件或关联链接条目 */
export interface TaskAttachmentItem {
  id: string // 附件唯一标识（用于去重与前端缓存键）
  name: string // 文件名或链接标题
  url: string // 带签名的下载或访问 URL
  kind: "image" | "file" | "link" // 资源类型：图片 / 普通文件 / 关联链接
  source: "note" | "comment" | "objectlink" | "customfield" // 来源位置
  size?: number // 文件字节大小（可选）
  mimeType?: string // MIME 类型（可选）
}

/** 任务评论条目 */
export interface TaskCommentItem {
  id: string // 评论动态 ID
  author: string // 评论作者展示文本
  content: string // 评论文本内容
  createdAt: string // 评论创建时间
  attachments: TaskAttachmentItem[] // 该评论附带的图片/文件附件
}
