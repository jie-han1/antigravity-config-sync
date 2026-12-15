import { spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import {
  RESOURCE_MIME_TYPE,
  registerAppResource,
  registerAppTool,
} from "@modelcontextprotocol/ext-apps/server"
import { z } from "zod"
import { ConfigStore, getPluginRoot, resolveDataDir } from "./config-store.js"
import { PLAN_DIR_NAME, PlanStore } from "./plan-store.js"
import { TeambitionBridge } from "./teambition-bridge.js"
import type {
  LocalPlanItem,
  PlanRelatedTask,
  PlanStatus,
  TaskAttachmentItem,
  TaskCommentItem,
  TeambitionTask,
} from "./types.js"

const APP_RESOURCE_URI = "ui://teambition-plan-hub/app-v15.html"

/**
 * 判断指定路径是否存在且为文件夹
 * @param dirPath - 本地目录绝对路径
 * @returns 目录存在返回 true，否则返回 false
 */
function isExistingDir(dirPath: string): boolean {
  try {
    const trimmed = dirPath.trim()
    if (!trimmed || !path.isAbsolute(trimmed)) return false
    return fs.existsSync(trimmed) && fs.statSync(trimmed).isDirectory()
  } catch {
    return false
  }
}

const configStore = new ConfigStore(resolveDataDir())
const planStore = new PlanStore()
const tbBridge = new TeambitionBridge()

/**
 * 读取打包后的单文件前端 HTML 内容（支持通过环境变量热替换路径）
 * @returns HTML 文本内容
 */
function loadAppHtml(): string {
  const customPath = process.env.TEAMBITION_HUB_APP_HTML?.trim()
  const htmlPath = customPath || path.resolve(getPluginRoot(), "dist", "ui", "index.html")
  if (!fs.existsSync(htmlPath)) {
    return `<!doctype html><html><body style="font-family:sans-serif;padding:24px;"><h3>UI 尚未构建</h3><p>未找到文件: ${htmlPath}</p></body></html>`
  }
  return fs.readFileSync(htmlPath, "utf8")
}

/**
 * 构造统一的工具 JSON 成功返回结构
 * @param summary - 给模型/调用方的可读文本摘要
 * @param data - 供 UI/结构化消费的 JSON 数据
 * @returns MCP CallToolResult
 */
function okResult(summary: string, data: Record<string, unknown>) {
  return {
    content: [{ type: "text" as const, text: summary }],
    structuredContent: data,
  }
}

/**
 * 构造统一的工具错误返回结构
 * @param err - 捕获到的异常或错误信息
 * @returns MCP CallToolResult (isError: true)
 */
function errorResult(err: unknown) {
  const message = err instanceof Error ? err.message : String(err)
  return {
    isError: true,
    content: [{ type: "text" as const, text: message }],
    structuredContent: { ok: false, error: message },
  }
}

/**
 * 创建并配置完整的 Teambition 计划联动 MCP App Server
 */
function createServer(): McpServer {
  const server = new McpServer({
    name: "teambition-plan-hub",
    version: "1.0.0",
  })

  // 1. 注册 MCP App 前端单文件 HTML 资源
  registerAppResource(
    server,
    "Teambition 计划面板",
    APP_RESOURCE_URI,
    {
      description: "Teambition 任务筛选、本地计划管理与状态同步面板",
      mimeType: RESOURCE_MIME_TYPE,
      _meta: {
        ui: {
          prefersBorder: false,
        },
      },
    },
    async () => ({
      contents: [
        {
          uri: APP_RESOURCE_URI,
          mimeType: RESOURCE_MIME_TYPE,
          text: loadAppHtml(),
          _meta: {
            ui: {
              prefersBorder: false,
            },
          },
        },
      ],
    }),
  )

  // 2. 注册模型 + UI 入口工具：打开/刷新 Teambition 计划联动面板
  registerAppTool(
    server,
    "open_teambition_hub",
    {
      title: "Teambition 计划",
      description:
        "打开 Teambition 计划联动面板，用于筛选项目与任务、将计划生成到指定本地项目的 teambitionPlan/ 目录、审查与执行计划，并在人工验收后手动更新 Teambition 任务状态。",
      inputSchema: {
        projectPath: z.string().optional().describe("默认选中的本地项目绝对路径（可选）"),
        tbProjectId: z.string().optional().describe("默认选中的 Teambition 项目 ID（可选）"),
        tab: z.enum(["tasks", "plans", "settings"]).optional().describe("默认激活的面板标签页"),
      },
      _meta: {
        ui: {
          resourceUri: APP_RESOURCE_URI,
          visibility: ["model", "app"],
        },
        "com.google.antigravity/ui": {
          entrypoints: [
            { type: "aux_pane", title: "Teambition 计划" },
            { type: "global", title: "Teambition 计划" },
          ],
        },
      },
    },
    async (args) => {
      try {
        const settings = configStore.getMaskedSettings()
        const defaultProjectPath =
          settings.localProjects.find((p) => p.exists !== false)?.path ||
          settings.localProjects[0]?.path ||
          ""
        const initialProjectPath = args.projectPath?.trim() || defaultProjectPath
        let initialPlans: ReturnType<PlanStore["listPlans"]> | null = null
        if (initialProjectPath) {
          try {
            initialPlans = planStore.listPlans(initialProjectPath)
          } catch {
            initialPlans = null
          }
        }
        return okResult(
          `已打开 Teambition 计划联动面板（已配置 ${settings.localProjects.length} 个本地项目，Token ${settings.hasToken ? "已配置" : "未配置"}）。`,
          {
            settings,
            initialTab: args.tab || "tasks",
            initialProjectPath,
            initialTbProjectId: args.tbProjectId || "",
            initialPlans,
          },
        )
      } catch (err) {
        return errorResult(err)
      }
    },
  )

  // 3. 注册模型 + App 可见工具：获取单条 Teambition 任务完整详情
  registerAppTool(
    server,
    "get_teambition_task_detail",
    {
      title: "获取 Teambition 任务详情",
      description: "根据 taskId 从 Teambition 获取完整任务标题、描述、状态、优先级、标签及链接。",
      inputSchema: {
        taskId: z.string().min(1).describe("Teambition 任务 ID"),
      },
      _meta: {
        ui: { visibility: ["model", "app"] },
      },
    },
    async ({ taskId }) => {
      try {
        const cfg = configStore.getConfig()
        const detail = await tbBridge.getTaskFullDetail(
          cfg.teambitionEndpoint,
          cfg.teambitionToken,
          taskId,
        )
        return okResult(
          `任务 ${detail.task.id}（${detail.task.content}）详情获取成功（含 ${detail.attachments.length} 个图片/附件，${detail.comments.length} 条评论）。`,
          detail as unknown as Record<string, unknown>,
        )
      } catch (err) {
        return errorResult(err)
      }
    },
  )

  // 4. 注册模型 + App 可见工具：列出指定本地项目 teambitionPlan/ 下的全部计划
  registerAppTool(
    server,
    "list_project_plans",
    {
      title: "列出本地项目计划",
      description: "扫描指定本地项目根目录下的 teambitionPlan/*.md 文件，返回计划列表及 existingTaskIds 用于去重。",
      inputSchema: {
        projectPath: z.string().min(1).describe("本地项目根目录绝对路径"),
      },
      _meta: {
        ui: { visibility: ["model", "app"] },
      },
    },
    async ({ projectPath }) => {
      try {
        const res = planStore.listPlans(projectPath)
        return okResult(
          `项目 ${res.projectPath} 下共有 ${res.plans.length} 份计划。`,
          res as unknown as Record<string, unknown>,
        )
      } catch (err) {
        return errorResult(err)
      }
    },
  )

  // 5. 注册模型 + App 可见工具：写入标准计划文件到目标项目 teambitionPlan/
  registerAppTool(
    server,
    "save_project_plan",
    {
      title: "保存计划到目标项目",
      description: "在指定本地项目的 teambitionPlan/ 目录下创建或更新任务计划文件（自动生成标准 Frontmatter 与安全文件名）。",
      inputSchema: {
        projectPath: z.string().min(1).describe("目标本地项目根目录绝对路径"),
        taskId: z.string().min(1).describe("主关联 Teambition 任务 ID"),
        taskIds: z
          .array(z.string().min(1))
          .optional()
          .describe("合并计划覆盖的全部 Teambition 任务 ID 列表（若与多条任务逻辑交叉并合并，务必传入全部关联 taskId）"),
        relatedTasks: z
          .array(
            z.object({
              taskId: z.string().min(1),
              uniqueId: z.number().optional(),
              title: z.string().min(1),
              taskUrl: z.string().min(1),
              tbStatusId: z.string().optional(),
              tbStatusName: z.string().optional(),
              priority: z.string().optional(),
              executor: z.string().optional(),
            }),
          )
          .optional()
          .describe("合并计划关联的各任务摘要列表（用于面板展示与一键多任务改状态）"),
        projectId: z.string().default("").describe("Teambition 项目 ID"),
        projectName: z.string().default("").describe("Teambition 项目名称"),
        title: z.string().min(1).describe("任务标题"),
        tbStatusId: z.string().default("").describe("Teambition 工作流状态 ID"),
        tbStatusName: z.string().default("").describe("Teambition 工作流状态名称"),
        priority: z.string().default("普通").describe("优先级显示文本"),
        executor: z.string().default("未指派").describe("执行人姓名"),
        planStatus: z
          .enum(["draft", "pending_review", "approved", "in_progress", "pending_acceptance", "rejected"])
          .optional()
          .describe("计划状态，默认 pending_review"),
        scope: z
          .enum(["single", "dual"])
          .optional()
          .describe("需求范围：single（单项目）或 dual（双端需求，仅在当前项目生成一份计划，执行时联动双端）"),
        companionProjectPath: z
          .string()
          .optional()
          .describe("双端需求时关联的另一端项目路径（仅作调研与执行参考，不在该目录生成计划）"),
        autoExecute: z
          .boolean()
          .optional()
          .describe("是否允许 AI 细化后跳过审查直接执行（默认 false）"),
        bodyMarkdown: z.string().min(1).describe("计划正文 Markdown 内容（不含 Frontmatter）"),
      },
      _meta: {
        ui: { visibility: ["model", "app"] },
      },
    },
    async (input) => {
      try {
        const saved = planStore.savePlan(input)
        const supersededNote =
          saved.supersededFiles && saved.supersededFiles.length > 0
            ? `（并已自动清理被合并的草稿：${saved.supersededFiles.join("、")}）`
            : ""
        return okResult(`已保存计划文件：${saved.filePath}${supersededNote}`, {
          plan: saved,
          supersededFiles: saved.supersededFiles || [],
        })
      } catch (err) {
        return errorResult(err)
      }
    },
  )

  // 6. 注册模型 + App 可见工具：更新本地计划状态与执行摘要
  registerAppTool(
    server,
    "set_project_plan_status",
    {
      title: "更新本地计划状态",
      description: "精确更新指定计划文件的 planStatus（保留人工编辑的正文），可选追加执行记录与变更摘要。",
      inputSchema: {
        projectPath: z.string().min(1).describe("本地项目根目录绝对路径"),
        taskId: z.string().min(1).describe("Teambition 任务 ID"),
        planStatus: z
          .enum(["draft", "pending_review", "approved", "in_progress", "pending_acceptance", "rejected"])
          .describe("目标计划状态"),
        executionSummary: z.string().optional().describe("可选的执行记录与验证结论摘要"),
      },
      _meta: {
        ui: { visibility: ["model", "app"] },
      },
    },
    async ({ projectPath, taskId, planStatus, executionSummary }) => {
      try {
        const updated = planStore.setPlanStatus(
          projectPath,
          taskId,
          planStatus as PlanStatus,
          executionSummary,
        )
        return okResult(`已将任务 ${taskId} 的计划状态更新为 ${planStatus}。`, { plan: updated })
      } catch (err) {
        return errorResult(err)
      }
    },
  )

  // ======================== 以下为仅 UI 面板可见的工具 ========================

  registerAppTool(
    server,
    "app_get_settings",
    {
      title: "读取插件配置",
      description: "获取脱敏后的插件配置（Token 仅返回预览）、本地项目列表与项目映射。",
      inputSchema: {},
      _meta: { ui: { visibility: ["app"] } },
    },
    async () => {
      try {
        const settings = configStore.getMaskedSettings()
        return okResult("读取设置成功", { settings })
      } catch (err) {
        return errorResult(err)
      }
    },
  )

  registerAppTool(
    server,
    "app_save_settings",
    {
      title: "保存插件配置",
      description: "保存个人 User Token、本地项目列表、项目映射与分页大小。",
      inputSchema: {
        teambitionToken: z.string().optional().describe("留空表示保持原有 Token 不变"),
        teambitionEndpoint: z.string().optional(),
        localProjects: z
          .array(
            z.object({
              id: z.string(),
              name: z.string(),
              path: z.string(),
            }),
          )
          .optional(),
        projectBindings: z.record(z.string(), z.string()).optional(),
        defaultPageSize: z.number().int().min(1).max(50).optional(),
        defaultStatusNames: z.array(z.string()).optional(),
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    async (args) => {
      try {
        const settings = configStore.saveSettings(args)
        return okResult("插件设置已保存", { settings })
      } catch (err) {
        return errorResult(err)
      }
    },
  )

  registerAppTool(
    server,
    "app_test_connection",
    {
      title: "测试 Teambition 连接",
      description: "校验当前配置的 Teambition User Token 连通性及远端工具数量。",
      inputSchema: {
        teambitionToken: z.string().optional().describe("若传入则使用该临时 Token 测试，否则使用已保存 Token"),
        teambitionEndpoint: z.string().optional(),
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    async (args) => {
      try {
        const cfg = configStore.getConfig()
        const token = args.teambitionToken?.trim() || cfg.teambitionToken
        const endpoint = args.teambitionEndpoint?.trim() || cfg.teambitionEndpoint
        const result = await tbBridge.testConnection(endpoint, token)
        return okResult(result.ok ? "连接成功" : `连接失败: ${result.error}`, { connection: result })
      } catch (err) {
        return errorResult(err)
      }
    },
  )

  registerAppTool(
    server,
    "app_list_tb_projects",
    {
      title: "查询 Teambition 项目列表",
      description: "按关键词或我参与的项目查询 Teambition 项目列表。",
      inputSchema: {
        keyword: z.string().optional(),
        myOnly: z.boolean().optional(),
        pageSize: z.number().int().min(1).max(100).optional(),
        pageToken: z.string().optional(),
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    async (args) => {
      try {
        const cfg = configStore.getConfig()
        const data = await tbBridge.listProjects(cfg.teambitionEndpoint, cfg.teambitionToken, args)
        return okResult(`获取到 ${data.projects.length} 个项目`, data as unknown as Record<string, unknown>)
      } catch (err) {
        return errorResult(err)
      }
    },
  )

  registerAppTool(
    server,
    "app_list_tb_statuses",
    {
      title: "查询 Teambition 项目工作流状态",
      description: "获取指定 Teambition 项目的所有有效工作流状态列表。",
      inputSchema: {
        projectId: z.string().min(1),
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    async ({ projectId }) => {
      try {
        const cfg = configStore.getConfig()
        const statuses = await tbBridge.listProjectStatuses(
          cfg.teambitionEndpoint,
          cfg.teambitionToken,
          projectId,
        )
        return okResult(`获取到 ${statuses.length} 个工作流状态`, { statuses })
      } catch (err) {
        return errorResult(err)
      }
    },
  )

  registerAppTool(
    server,
    "app_query_tb_tasks",
    {
      title: "筛选 Teambition 项目任务",
      description: "按项目、工作流状态、关键词、指派人及分页筛选任务，并标注本地是否已存在计划。",
      inputSchema: {
        projectId: z.string().min(1),
        localProjectPath: z.string().optional(),
        statusIds: z.array(z.string()).optional(),
        keyword: z.string().optional(),
        unfinished: z.boolean().optional(),
        assignedToMe: z.boolean().optional(),
        unassigned: z.boolean().optional(),
        hideExisting: z.boolean().optional(),
        page: z.number().int().min(1).optional(),
        pageSize: z.number().int().min(1).max(50).optional(),
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    async (args) => {
      try {
        const cfg = configStore.getConfig()
        let existingPlanMap = new Map<string, { status: PlanStatus; filePath: string }>()
        if (args.localProjectPath?.trim()) {
          try {
            const localRes = planStore.listPlans(args.localProjectPath)
            existingPlanMap = new Map()
            for (const p of localRes.plans) {
              const ids = p.taskIds && p.taskIds.length > 0 ? p.taskIds : [p.taskId]
              for (const tid of ids) {
                existingPlanMap.set(tid, { status: p.planStatus, filePath: p.filePath })
              }
            }
          } catch {
            existingPlanMap = new Map()
          }
        }

        const queryRes = await tbBridge.queryProjectTasks(cfg.teambitionEndpoint, cfg.teambitionToken, {
          projectId: args.projectId,
          statusIds: args.statusIds,
          keyword: args.keyword,
          unfinished: args.unfinished,
          assignedToMe: args.assignedToMe,
          unassigned: args.unassigned,
          hideExisting: args.hideExisting,
          excludeTaskIds: Array.from(existingPlanMap.keys()),
          page: args.page,
          pageSize: args.pageSize ?? cfg.defaultPageSize,
        })

        const enrichedTasks = queryRes.tasks.map((t) => {
          const hit = existingPlanMap.get(t.id)
          return {
            ...t,
            hasLocalPlan: Boolean(hit),
            localPlanStatus: hit?.status,
            localPlanPath: hit?.filePath,
          }
        })

        return okResult(`匹配到 ${queryRes.totalMatched} 条任务，当前第 ${queryRes.page} 页`, {
          ...queryRes,
          tasks: enrichedTasks,
        })
      } catch (err) {
        return errorResult(err)
      }
    },
  )

  registerAppTool(
    server,
    "app_list_local_plans",
    {
      title: "面板读取本地计划列表",
      description: "读取指定本地项目 teambitionPlan/ 目录下的全部计划，并附带 .gitignore 忽略检查结果。",
      inputSchema: {
        projectPath: z.string().min(1),
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    async ({ projectPath }) => {
      try {
        if (!isExistingDir(projectPath)) {
          const resolved = projectPath.trim() ? path.resolve(projectPath.trim()) : ""
          return okResult("目标本地项目目录已不存在（可能已删除分支/工作树）", {
            projectPath: resolved,
            planDir: resolved ? path.join(resolved, PLAN_DIR_NAME) : "",
            plans: [],
            existingTaskIds: [],
            hasGitignoreRule: true,
            directoryExists: false,
          })
        }
        const res = planStore.listPlans(projectPath)
        const gitignore = planStore.ensurePlanGitignore(projectPath, false)
        return okResult(`共 ${res.plans.length} 份计划`, {
          ...res,
          hasGitignoreRule: gitignore.hasIgnoreRule,
          directoryExists: true,
        })
      } catch (err) {
        return errorResult(err)
      }
    },
  )

  registerAppTool(
    server,
    "app_read_local_plan",
    {
      title: "读取本地计划正文",
      description: "读取指定本地项目某条任务的计划文件全文用于内嵌预览。",
      inputSchema: {
        projectPath: z.string().min(1),
        taskId: z.string().min(1),
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    async ({ projectPath, taskId }) => {
      try {
        const res = planStore.readPlan(projectPath, taskId)
        return okResult(`读取计划 ${res.plan.fileName} 成功`, res as unknown as Record<string, unknown>)
      } catch (err) {
        return errorResult(err)
      }
    },
  )

  registerAppTool(
    server,
    "app_delete_local_plan",
    {
      title: "删除本地计划文件",
      description: "安全删除指定本地项目 teambitionPlan/ 目录下的对应任务计划文件。",
      inputSchema: {
        projectPath: z.string().min(1),
        taskId: z.string().min(1),
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    async ({ projectPath, taskId }) => {
      try {
        if (!isExistingDir(projectPath)) {
          return okResult("本地目录已不存在，无需删除", {
            deleted: false,
            alreadyMissing: true,
            filePath: "",
            fileName: "",
          })
        }
        try {
          const res = planStore.deletePlan(projectPath, taskId)
          return okResult(`已移除计划文件 ${res.fileName}`, res as unknown as Record<string, unknown>)
        } catch (delErr) {
          const msg = delErr instanceof Error ? delErr.message : String(delErr)
          if (msg.includes("未找到任务") || msg.includes("不存在")) {
            return okResult("本地计划文件已不存在，无需删除", {
              deleted: false,
              alreadyMissing: true,
              filePath: "",
              fileName: "",
            })
          }
          throw delErr
        }
      } catch (err) {
        return errorResult(err)
      }
    },
  )

  registerAppTool(
    server,
    "app_get_available_statuses",
    {
      title: "获取任务可流转状态",
      description: "查询任务当前状态与 Teambition 允许流转到的全部目标工作流状态。",
      inputSchema: {
        taskId: z.string().min(1),
        projectId: z.string().optional(),
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    async ({ taskId, projectId }) => {
      try {
        const cfg = configStore.getConfig()
        const data = await tbBridge.getAvailableTaskStatuses(
          cfg.teambitionEndpoint,
          cfg.teambitionToken,
          taskId,
          projectId,
        )
        return okResult(`获取到 ${data.availableStatuses.length} 个可选状态`, data as unknown as Record<string, unknown>)
      } catch (err) {
        return errorResult(err)
      }
    },
  )

  registerAppTool(
    server,
    "app_update_tb_task_status",
    {
      title: "修改任务状态并按需清理计划",
      description:
        "调用 Teambition 修改任务工作流状态并回查校验远端生效；仅在校验成功后按选项移除本地计划文件。",
      inputSchema: {
        projectPath: z.string().optional().describe("本地项目根目录绝对路径（可选；分支目录已删除时仍可修改远端状态）"),
        taskId: z.string().min(1),
        taskIds: z
          .array(z.string().min(1))
          .optional()
          .describe("合并计划需同步修改的全部 Teambition 任务 ID 列表（不传则仅更新 taskId）"),
        targetStatusId: z.string().min(1),
        updateNote: z.string().optional(),
        addComment: z.string().optional(),
        removeLocalPlan: z.boolean().default(true),
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    async (args) => {
      try {
        const cfg = configStore.getConfig()
        const targetIds = Array.from(
          new Set((args.taskIds && args.taskIds.length > 0 ? args.taskIds : [args.taskId]).map((id) => id.trim()).filter(Boolean)),
        )
        const updatedTasks: TeambitionTask[] = []
        const failedTasks: Array<{ taskId: string; error: string }> = []
        const commentErrors: string[] = []
        let commentPostedAny = false

        for (const tid of targetIds) {
          try {
            const updateRes = await tbBridge.updateTaskStatus(
              cfg.teambitionEndpoint,
              cfg.teambitionToken,
              {
                taskId: tid,
                targetStatusId: args.targetStatusId,
                updateNote: args.updateNote,
                addComment: args.addComment,
              },
            )
            updatedTasks.push(updateRes.updatedTask)
            if (updateRes.commentPosted) commentPostedAny = true
            if (updateRes.commentError) commentErrors.push(`${tid}: ${updateRes.commentError}`)
          } catch (err) {
            failedTasks.push({
              taskId: tid,
              error: err instanceof Error ? err.message : String(err),
            })
          }
        }

        if (updatedTasks.length === 0 && failedTasks.length > 0) {
          throw new Error(failedTasks.map((f) => `${f.taskId}: ${f.error}`).join("；"))
        }

        let removedPlan: { deleted: boolean; filePath: string; fileName: string } | null = null
        let localPlanAlreadyMissing = false
        let removePlanError: string | undefined
        if (args.removeLocalPlan && failedTasks.length === 0) {
          const cleanProjectPath = args.projectPath?.trim() || ""
          if (!cleanProjectPath || !isExistingDir(cleanProjectPath)) {
            localPlanAlreadyMissing = true
          } else {
            try {
              removedPlan = planStore.deletePlan(cleanProjectPath, args.taskId)
            } catch (delErr) {
              const msg = delErr instanceof Error ? delErr.message : String(delErr)
              if (msg.includes("未找到任务") || msg.includes("不存在")) {
                localPlanAlreadyMissing = true
              } else {
                removePlanError = msg
              }
            }
          }
        }

        const primaryUpdated = updatedTasks[0] || null
        const statusText = primaryUpdated?.tfsName || args.targetStatusId
        return okResult(
          `已更新 ${updatedTasks.length}/${targetIds.length} 条任务状态为「${statusText}」${removedPlan ? `，并已移除本地计划 ${removedPlan.fileName}` : ""}。`,
          {
            updatedTask: primaryUpdated,
            updatedTasks,
            failedTasks,
            commentPosted: commentPostedAny,
            commentError: commentErrors.length > 0 ? commentErrors.join("；") : undefined,
            removedPlan,
            localPlanAlreadyMissing,
            removePlanError,
          },
        )
      } catch (err) {
        return errorResult(err)
      }
    },
  )

  registerAppTool(
    server,
    "app_ensure_plan_gitignore",
    {
      title: "配置目标项目 gitignore",
      description: "检查并在指定本地项目 .gitignore 中追加 /teambitionPlan/ 忽略规则。",
      inputSchema: {
        projectPath: z.string().min(1),
        write: z.boolean().default(true),
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    async ({ projectPath, write }) => {
      try {
        const res = planStore.ensurePlanGitignore(projectPath, write)
        return okResult(
          res.updated ? `已向 ${res.gitignorePath} 追加 /${PLAN_DIR_NAME}/` : "忽略规则状态检查完成",
          res as unknown as Record<string, unknown>,
        )
      } catch (err) {
        return errorResult(err)
      }
    },
  )

  registerAppTool(
    server,
    "app_get_task_full_detail",
    {
      title: "面板查看任务完整详情",
      description: "获取指定 Teambition 任务的完整详情与子任务列表。",
      inputSchema: {
        taskId: z.string().min(1),
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    async ({ taskId }) => {
      try {
        const cfg = configStore.getConfig()
        const detail = await tbBridge.getTaskFullDetail(
          cfg.teambitionEndpoint,
          cfg.teambitionToken,
          taskId,
        )
        return okResult(`获取任务 ${taskId} 详情成功`, detail as unknown as Record<string, unknown>)
      } catch (err) {
        return errorResult(err)
      }
    },
  )

  registerAppTool(
    server,
    "app_batch_update_tb_task_status",
    {
      title: "批量修改任务工作流状态",
      description: "批量更新多条 Teambition 任务的工作流状态并回查校验，按需清理对应本地计划。",
      inputSchema: {
        taskIds: z.array(z.string().min(1)).min(1),
        targetStatusId: z.string().min(1),
        updateNote: z.string().optional(),
        localProjectPath: z.string().optional(),
        removeLocalPlan: z.boolean().default(false),
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    async (args) => {
      try {
        const cfg = configStore.getConfig()
        const batchRes = await tbBridge.batchUpdateTaskStatus(
          cfg.teambitionEndpoint,
          cfg.teambitionToken,
          {
            taskIds: args.taskIds,
            targetStatusId: args.targetStatusId,
            updateNote: args.updateNote,
          },
        )

        const removedFiles: string[] = []
        if (args.removeLocalPlan && args.localProjectPath?.trim()) {
          for (const taskId of batchRes.succeededIds) {
            try {
              const delRes = planStore.deletePlan(args.localProjectPath, taskId)
              removedFiles.push(delRes.fileName)
            } catch {
              // 目标任务在本地无计划文件时忽略
            }
          }
        }

        return okResult(
          `批量更新完成：成功 ${batchRes.succeededIds.length} 条，失败 ${batchRes.failedItems.length} 条。`,
          {
            ...batchRes,
            removedFiles,
          },
        )
      } catch (err) {
        return errorResult(err)
      }
    },
  )

  registerAppTool(
    server,
    "app_fetch_image_data_url",
    {
      title: "安全代理加载 Teambition 图片",
      description: "下载 Teambition/OSS 签名图片并转为 Base64 Data URL 供面板内嵌预览。",
      inputSchema: {
        url: z.string().url().describe("带签名的图片 HTTPS URL"),
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    async ({ url }) => {
      try {
        const res = await tbBridge.fetchImageAsDataUrl(url)
        return okResult(`图片加载成功 (${res.byteLength} 字节)`, res as unknown as Record<string, unknown>)
      } catch (err) {
        return errorResult(err)
      }
    },
  )

  registerAppTool(
    server,
    "app_create_plan_drafts",
    {
      title: "直接落盘 Teambition 计划草稿",
      description: "自动拉取指定任务的完整详情（含图片、附件、评论、子任务）并直接写入目标项目 teambitionPlan/ 目录，等待 AI 细化。",
      inputSchema: {
        projectPath: z.string().min(1).describe("目标本地项目根目录绝对路径"),
        taskIds: z.array(z.string().min(1)).min(1).describe("选中的 Teambition 任务 ID 列表"),
        scope: z.enum(["single", "dual"]).default("single").describe("需求范围：single 或 dual"),
        companionProjectPath: z.string().optional().describe("双端需求时关联的另一端参考目录"),
        extraNote: z.string().optional().describe("用户在生成前补充的说明内容"),
        groupingMode: z
          .enum(["auto", "merge", "separate"])
          .default("auto")
          .describe("多任务组织策略：auto（由 AI 判断交叉并决定合并或拆分）、merge（立即合并为同一份计划）、separate（分别独立生成）"),
        mergedTitle: z.string().optional().describe("当 groupingMode=merge 时的自定义计划标题（可选）"),
        autoExecute: z
          .boolean()
          .default(false)
          .describe("是否在 AI 细化计划后立即执行（跳过人工审查，默认 false）"),
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    async (args) => {
      try {
        const cfg = configStore.getConfig()
        const createdPlans: LocalPlanItem[] = []
        const failedItems: Array<{ taskId: string; error: string }> = []
        const fetchedDetails: Array<{
          task: TeambitionTask
          subtasks: TeambitionTask[]
          attachments: TaskAttachmentItem[]
          comments: TaskCommentItem[]
        }> = []

        for (const taskId of args.taskIds) {
          try {
            const detail = await tbBridge.getTaskFullDetail(
              cfg.teambitionEndpoint,
              cfg.teambitionToken,
              taskId,
            )
            fetchedDetails.push(detail)
          } catch (err) {
            failedItems.push({
              taskId,
              error: err instanceof Error ? err.message : String(err),
            })
          }
        }

        if (fetchedDetails.length > 1 && args.groupingMode === "merge") {
          const primary = fetchedDetails[0].task
          const relatedTasks: PlanRelatedTask[] = fetchedDetails.map((d) => ({
            taskId: d.task.id,
            uniqueId: d.task.uniqueId,
            title: d.task.content,
            taskUrl: d.task.taskUrl,
            tbStatusId: d.task.tfsId,
            tbStatusName: d.task.tfsName || "",
            priority: d.task.priorityName || "普通",
            executor: d.task.executorName || "未指派",
          }))
          const defaultMergedTitle = `联合计划(${fetchedDetails.length}项)：${fetchedDetails
            .slice(0, 2)
            .map((d) => d.task.content)
            .join(" + ")}${fetchedDetails.length > 2 ? " 等" : ""}`
          const mergedTitle = args.mergedTitle?.trim() || defaultMergedTitle
          const bodyMarkdown = buildMergedPlanDraftMarkdown({
            mergedTitle,
            details: fetchedDetails,
            scope: args.scope,
            companionProjectPath: args.companionProjectPath?.trim() || "",
            extraNote: args.extraNote?.trim() || "",
          })
          const saved = planStore.savePlan({
            projectPath: args.projectPath,
            taskId: primary.id,
            taskIds: fetchedDetails.map((d) => d.task.id),
            relatedTasks,
            projectId: primary.projectId,
            projectName: primary.projectName || "",
            title: mergedTitle,
            tbStatusId: primary.tfsId,
            tbStatusName: primary.tfsName || "",
            priority: primary.priorityName || "普通",
            executor: primary.executorName || "未指派",
            planStatus: "draft",
            scope: args.scope,
            companionProjectPath: args.companionProjectPath?.trim() || "",
            autoExecute: args.autoExecute,
            bodyMarkdown,
          })
          createdPlans.push(saved)
        } else {
          for (const detail of fetchedDetails) {
            const bodyMarkdown = buildPlanDraftMarkdown({
              task: detail.task,
              subtasks: detail.subtasks,
              attachments: detail.attachments,
              comments: detail.comments,
              scope: args.scope,
              companionProjectPath: args.companionProjectPath?.trim() || "",
              extraNote: args.extraNote?.trim() || "",
            })
            const saved = planStore.savePlan({
              projectPath: args.projectPath,
              taskId: detail.task.id,
              projectId: detail.task.projectId,
              projectName: detail.task.projectName || "",
              title: detail.task.content,
              tbStatusId: detail.task.tfsId,
              tbStatusName: detail.task.tfsName || "",
              priority: detail.task.priorityName || "普通",
              executor: detail.task.executorName || "未指派",
              planStatus: "draft",
              scope: args.scope,
              companionProjectPath: args.companionProjectPath?.trim() || "",
              autoExecute: args.autoExecute,
              bodyMarkdown,
            })
            createdPlans.push(saved)
          }
        }

        const gitignore = planStore.ensurePlanGitignore(args.projectPath, false)
        return okResult(
          `已写入 ${createdPlans.length} 份计划草稿到 ${args.projectPath}/${PLAN_DIR_NAME}/（失败 ${failedItems.length} 条）。`,
          {
            createdPlans,
            failedItems,
            hasGitignoreRule: gitignore.hasIgnoreRule,
            groupingMode: args.groupingMode,
          },
        )
      } catch (err) {
        return errorResult(err)
      }
    },
  )

  registerAppTool(
    server,
    "app_copy_to_clipboard",
    {
      title: "写入系统剪贴板",
      description: "将口令或文本直接写入本机系统剪贴板，绕开沙盒 iframe 剪贴板限制。",
      inputSchema: {
        text: z.string().min(1).describe("待写入剪贴板的文本内容"),
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    async ({ text }) => {
      try {
        copyToSystemClipboard(text)
        return okResult("已写入系统剪贴板", { copied: true })
      } catch (err) {
        return errorResult(err)
      }
    },
  )

  return server
}

/**
 * 跨平台写入系统剪贴板（优先 macOS pbcopy）
 * @param text - 待写入的纯文本
 */
function copyToSystemClipboard(text: string): void {
  if (process.platform === "darwin") {
    const res = spawnSync("pbcopy", [], { input: text, encoding: "utf8" })
    if (res.status === 0) return
    throw new Error(res.stderr || "pbcopy 执行失败")
  }
  if (process.platform === "win32") {
    const res = spawnSync("clip", [], { input: text, encoding: "utf8" })
    if (res.status === 0) return
    throw new Error(res.stderr || "clip 执行失败")
  }
  for (const [cmd, args] of [
    ["wl-copy", []],
    ["xclip", ["-selection", "clipboard"]],
    ["xsel", ["--clipboard", "--input"]],
  ] as const) {
    const res = spawnSync(cmd, [...args], { input: text, encoding: "utf8" })
    if (res.status === 0) return
  }
  throw new Error("未找到可用的系统剪贴板命令")
}

/**
 * 拼装标准化任务计划草稿 Markdown 正文
 * @param params - 完整任务详情与用户配置参数
 * @returns Markdown 正文
 */
function formatScopeDesc(scope: "single" | "dual", companionProjectPath: string): string {
  return scope === "dual"
    ? `双端需求（PC 端 + 手机端联动；仅在当前项目保留一份计划，执行时须加载 \`change-application-for-multiple-projects\` 技能联动修改两端${companionProjectPath ? `；关联参考目录：${companionProjectPath}` : ""}）`
    : "单项目需求"
}

/**
 * 拼装标准化任务计划草稿 Markdown 正文
 * @param params - 完整任务详情与用户配置参数
 * @returns Markdown 正文
 */
function buildPlanDraftMarkdown(params: {
  task: TeambitionTask
  subtasks: TeambitionTask[]
  attachments: TaskAttachmentItem[]
  comments: TaskCommentItem[]
  scope: "single" | "dual"
  companionProjectPath: string
  extraNote: string
}): string {
  const { task, subtasks, attachments, comments, scope, companionProjectPath, extraNote } = params
  const scopeDesc = formatScopeDesc(scope, companionProjectPath)

  const lines: string[] = [
    `# ${task.content}`,
    "",
    "## 任务原文与背景",
    `- **Teambition 链接**：${task.taskUrl}`,
    `- **所属项目**：${task.projectName || "未知"} | **当前状态**：${task.tfsName || "未知"} | **端**：${task.platformName || "未设置"} | **优先级**：${task.priorityName || "普通"} | **执行人**：${task.executorName || "未指派"}`,
    `- **生成范围**：${scopeDesc}`,
    `- **任务描述**：`,
    task.note ? task.note : "（无文字描述）",
    "",
    "## 补充需求说明",
    extraNote || "无",
  ]

  if (attachments.length > 0) {
    lines.push("", "## 任务图片与附件")
    for (const att of attachments) {
      lines.push(`- [${att.kind}] ${att.name}（来源：${att.source}）— ${att.url}`)
    }
  }

  if (comments.length > 0) {
    lines.push("", "## 任务评论摘要")
    for (const c of comments) {
      lines.push(`- **${c.author}**（${c.createdAt || "-"}）：${c.content}`)
    }
  }

  if (subtasks.length > 0) {
    lines.push("", "## 子任务清单")
    for (const s of subtasks) {
      lines.push(`- [ ] ${s.content}（${s.tfsName || (s.isDone ? "已完成" : "未完成")}）`)
    }
  }

  lines.push(
    "",
    "## 代码影响范围（待 AI 结合代码库细化）",
    "- 待分析",
    "",
    "## 实施步骤（待 AI 结合代码库细化）",
    "1. 待结合代码库补全具体实施方案",
    "",
    "## 风险与待确认事项",
    "- 待确认",
    "",
    "## 自测与人工验收清单",
    "- [ ] 类型检查与相关模块校验通过",
    "- [ ] 人工验收通过后在面板修改 Teambition 任务状态",
  )

  return lines.join("\n")
}

/**
 * 拼装多任务合并计划草稿 Markdown 正文
 * @param params - 合并标题、多任务完整详情与用户配置参数
 * @returns 合并后的 Markdown 正文
 */
function buildMergedPlanDraftMarkdown(params: {
  mergedTitle: string
  details: Array<{
    task: TeambitionTask
    subtasks: TeambitionTask[]
    attachments: TaskAttachmentItem[]
    comments: TaskCommentItem[]
  }>
  scope: "single" | "dual"
  companionProjectPath: string
  extraNote: string
}): string {
  const { mergedTitle, details, scope, companionProjectPath, extraNote } = params
  const scopeDesc = formatScopeDesc(scope, companionProjectPath)

  const lines: string[] = [
    `# ${mergedTitle}`,
    "",
    "## 包含任务清单",
    `- **生成范围**：${scopeDesc}`,
    `- **关联任务数**：${details.length} 条`,
    "",
    "| 编号 | 任务标题 | 端 | 状态 | 优先级 | 执行人 | Teambition 链接 |",
    "| :--- | :--- | :--- | :--- | :--- | :--- | :--- |",
  ]

  for (const d of details) {
    const t = d.task
    const num = t.uniqueId ? `#${t.uniqueId}` : t.id.slice(0, 8)
    const safeContent = t.content.replace(/\|/g, "\\|")
    lines.push(
      `| ${num} | ${safeContent} | ${t.platformName || "未设置"} | ${t.tfsName || "未知"} | ${t.priorityName || "普通"} | ${t.executorName || "未指派"} | ${t.taskUrl} |`,
    )
  }

  lines.push("", "## 补充需求说明", extraNote || "无")

  for (let i = 0; i < details.length; i += 1) {
    const { task, subtasks, attachments, comments } = details[i]
    const numPrefix = task.uniqueId ? `#${task.uniqueId} ` : ""
    lines.push(
      "",
      `## 任务 ${i + 1}：${numPrefix}${task.content}`,
      `- **Teambition ID**：\`${task.id}\` | **链接**：${task.taskUrl}`,
      `- **所属项目**：${task.projectName || "未知"} | **当前状态**：${task.tfsName || "未知"} | **端**：${task.platformName || "未设置"} | **优先级**：${task.priorityName || "普通"} | **执行人**：${task.executorName || "未指派"}`,
      "- **任务描述**：",
      task.note ? task.note : "（无文字描述）",
    )
    if (attachments.length > 0) {
      lines.push("- **图片与附件**：")
      for (const att of attachments) {
        lines.push(`  - [${att.kind}] ${att.name}（来源：${att.source}）— ${att.url}`)
      }
    }
    if (comments.length > 0) {
      lines.push("- **评论摘要**：")
      for (const c of comments) {
        lines.push(`  - **${c.author}**（${c.createdAt || "-"}）：${c.content}`)
      }
    }
    if (subtasks.length > 0) {
      lines.push("- **子任务清单**：")
      for (const s of subtasks) {
        lines.push(`  - [ ] ${s.content}（${s.tfsName || (s.isDone ? "已完成" : "未完成")}）`)
      }
    }
  }

  lines.push(
    "",
    "## 逻辑交叉点与联动分析（待 AI 结合代码库细化）",
    "- 待分析上述任务共同涉及的组件、状态流、接口与边界依赖",
    "",
    "## 代码影响范围（待 AI 结合代码库细化）",
    "- 待分析",
    "",
    "## 实施步骤（待 AI 结合代码库细化）",
    "1. 待结合代码库补全统筹实施方案",
    "",
    "## 风险与待确认事项",
    "- 待确认",
    "",
    "## 自测与人工验收清单",
    "- [ ] 类型检查与相关模块校验通过",
  )

  for (const d of details) {
    lines.push(`- [ ] 任务「${d.task.content}」需求点验收通过`)
  }
  lines.push("- [ ] 人工验收通过后在面板一次性更新全部关联 Teambition 任务状态")

  return lines.join("\n")
}

async function main(): Promise<void> {
  const server = createServer()
  const transport = new StdioServerTransport()
  await server.connect(transport)
  console.error("[teambition-plan-hub] MCP App Server 已就绪 (stdio)")
}

main().catch((err) => {
  console.error("[teambition-plan-hub] 服务启动异常:", err)
  process.exit(1)
})
