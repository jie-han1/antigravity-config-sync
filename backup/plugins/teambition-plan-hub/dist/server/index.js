// server/index.ts
import { spawnSync } from "node:child_process";
import fs3 from "node:fs";
import path3 from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  RESOURCE_MIME_TYPE,
  registerAppResource,
  registerAppTool
} from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";

// server/config-store.ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
var DEFAULT_ENDPOINT = "https://open.teambition.com/api/mcp/v2";
var DEFAULT_PAGE_SIZE = 10;
function isExistingDir(dirPath) {
  try {
    const trimmed = dirPath.trim();
    return Boolean(trimmed) && fs.existsSync(trimmed) && fs.statSync(trimmed).isDirectory();
  } catch {
    return false;
  }
}
function getPluginRoot() {
  const currentFile = fileURLToPath(import.meta.url);
  const dir = path.dirname(currentFile);
  if (path.basename(dir) === "server" && path.basename(path.dirname(dir)) === "dist") {
    return path.resolve(dir, "..", "..");
  }
  return path.resolve(dir, "..");
}
function resolveDataDir(argv = process.argv.slice(2)) {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith("--data_dir=")) {
      const value = arg.slice("--data_dir=".length).trim();
      if (value) return path.resolve(value);
    }
    if (arg === "--data_dir" && argv[i + 1]) {
      const value = argv[i + 1].trim();
      if (value) return path.resolve(value);
    }
  }
  return path.join(os.homedir(), ".gemini", "config", "plugin-data", "teambition-plan-hub");
}
function createDefaultConfig() {
  return {
    teambitionToken: "",
    teambitionEndpoint: DEFAULT_ENDPOINT,
    localProjects: [],
    projectBindings: {},
    defaultPageSize: DEFAULT_PAGE_SIZE,
    defaultStatusNames: []
  };
}
function normalizeLocalProjects(projects) {
  if (!Array.isArray(projects)) return [];
  const seenPaths = /* @__PURE__ */ new Set();
  const result = [];
  for (const item of projects) {
    if (!item || typeof item !== "object") continue;
    const raw = item;
    const rawPath = typeof raw.path === "string" ? raw.path.trim() : "";
    const rawName = typeof raw.name === "string" ? raw.name.trim() : "";
    if (!rawPath) continue;
    const resolvedPath = path.resolve(rawPath);
    if (seenPaths.has(resolvedPath)) continue;
    seenPaths.add(resolvedPath);
    const id = typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : `proj-${result.length + 1}-${path.basename(resolvedPath)}`;
    result.push({
      id,
      name: rawName || path.basename(resolvedPath),
      path: resolvedPath
    });
  }
  return result;
}
function maskToken(token) {
  const trimmed = token.trim();
  if (!trimmed) return "";
  if (trimmed.length <= 10) return `${trimmed.slice(0, 2)}***`;
  return `${trimmed.slice(0, 6)}...${trimmed.slice(-4)}`;
}
var ConfigStore = class {
  dataDir;
  configPath;
  seedPath;
  constructor(dataDir = resolveDataDir()) {
    this.dataDir = dataDir;
    this.configPath = path.join(this.dataDir, "config.json");
    this.seedPath = path.join(getPluginRoot(), ".seed-config.json");
    this.ensureInitialized();
  }
  /**
   * 确保持久化目录存在，并执行首次种子配置迁移（迁移后删除种子文件）
   */
  ensureInitialized() {
    fs.mkdirSync(this.dataDir, { recursive: true, mode: 448 });
    if (!fs.existsSync(this.configPath) && fs.existsSync(this.seedPath)) {
      try {
        const raw = fs.readFileSync(this.seedPath, "utf8");
        const parsed = JSON.parse(raw);
        this.writeRawConfig(this.mergeConfig(createDefaultConfig(), parsed));
        fs.unlinkSync(this.seedPath);
      } catch (err) {
        console.error("[teambition-plan-hub] \u8FC1\u79FB\u79CD\u5B50\u914D\u7F6E\u5931\u8D25:", err);
      }
    }
  }
  /**
   * 合并并校验配置字段
   * @param base - 基础配置
   * @param patch - 待覆盖的字段补丁
   * @returns 合并后的完整配置
   */
  mergeConfig(base, patch) {
    const nextToken = typeof patch.teambitionToken === "string" ? patch.teambitionToken.trim() : base.teambitionToken;
    const nextEndpoint = typeof patch.teambitionEndpoint === "string" && patch.teambitionEndpoint.trim() ? patch.teambitionEndpoint.trim() : base.teambitionEndpoint;
    const nextProjects = patch.localProjects !== void 0 ? normalizeLocalProjects(patch.localProjects) : base.localProjects;
    const nextBindings = patch.projectBindings && typeof patch.projectBindings === "object" ? Object.fromEntries(
      Object.entries(patch.projectBindings).filter(([k, v]) => Boolean(k) && typeof v === "string" && v.trim()).map(([k, v]) => [k, path.resolve(v.trim())])
    ) : base.projectBindings;
    const nextPageSize = typeof patch.defaultPageSize === "number" && Number.isFinite(patch.defaultPageSize) ? Math.max(1, Math.min(50, Math.floor(patch.defaultPageSize))) : base.defaultPageSize;
    const nextStatusNames = Array.isArray(patch.defaultStatusNames) ? patch.defaultStatusNames.filter((s) => typeof s === "string" && Boolean(s.trim())) : base.defaultStatusNames;
    return {
      teambitionToken: nextToken,
      teambitionEndpoint: nextEndpoint,
      localProjects: nextProjects,
      projectBindings: nextBindings,
      defaultPageSize: nextPageSize,
      defaultStatusNames: nextStatusNames
    };
  }
  /**
   * 以 0600 权限原子写入配置文件
   * @param config - 完整配置对象
   */
  writeRawConfig(config) {
    fs.mkdirSync(this.dataDir, { recursive: true, mode: 448 });
    const tmpPath = `${this.configPath}.tmp-${process.pid}`;
    fs.writeFileSync(tmpPath, JSON.stringify(config, null, 2), { encoding: "utf8", mode: 384 });
    fs.renameSync(tmpPath, this.configPath);
    fs.chmodSync(this.configPath, 384);
  }
  /**
   * 读取完整配置（仅服务端内部使用）
   * @returns 当前完整配置
   */
  getConfig() {
    if (!fs.existsSync(this.configPath)) {
      const defaults = createDefaultConfig();
      this.writeRawConfig(defaults);
      return defaults;
    }
    try {
      const raw = fs.readFileSync(this.configPath, "utf8");
      const parsed = JSON.parse(raw);
      return this.mergeConfig(createDefaultConfig(), parsed);
    } catch (err) {
      console.error("[teambition-plan-hub] \u8BFB\u53D6\u914D\u7F6E\u5931\u8D25\uFF0C\u4F7F\u7528\u9ED8\u8BA4\u914D\u7F6E:", err);
      return createDefaultConfig();
    }
  }
  /**
   * 获取脱敏配置（安全返回给前端 UI）
   * @returns 不含明文 Token 的设置视图
   */
  getMaskedSettings() {
    const cfg = this.getConfig();
    return {
      hasToken: Boolean(cfg.teambitionToken),
      tokenPreview: maskToken(cfg.teambitionToken),
      teambitionEndpoint: cfg.teambitionEndpoint,
      localProjects: cfg.localProjects.map((proj) => ({
        ...proj,
        exists: isExistingDir(proj.path)
      })),
      projectBindings: cfg.projectBindings,
      defaultPageSize: cfg.defaultPageSize,
      defaultStatusNames: cfg.defaultStatusNames
    };
  }
  /**
   * 更新并持久化配置；若未传 teambitionToken 或传空串，则保留原有 Token
   * @param patch - 待更新配置项
   * @returns 更新后的脱敏设置
   */
  saveSettings(patch) {
    const current = this.getConfig();
    const cleanPatch = { ...patch };
    if (typeof cleanPatch.teambitionToken === "string" && !cleanPatch.teambitionToken.trim()) {
      delete cleanPatch.teambitionToken;
    }
    const merged = this.mergeConfig(current, cleanPatch);
    this.writeRawConfig(merged);
    return this.getMaskedSettings();
  }
};

// server/plan-store.ts
import fs2 from "node:fs";
import path2 from "node:path";
var PLAN_DIR_NAME = "teambitionPlan";
var VALID_PLAN_STATUSES = /* @__PURE__ */ new Set([
  "draft",
  "pending_review",
  "approved",
  "in_progress",
  "pending_acceptance",
  "rejected"
]);
function resolveProjectAndPlanDir(projectPath) {
  const trimmed = projectPath.trim();
  if (!trimmed || !path2.isAbsolute(trimmed)) {
    throw new Error(`\u9879\u76EE\u8DEF\u5F84\u5FC5\u987B\u4E3A\u6709\u6548\u7684\u7EDD\u5BF9\u8DEF\u5F84\uFF0C\u6536\u5230: "${projectPath}"`);
  }
  const projectRoot = path2.resolve(trimmed);
  if (!fs2.existsSync(projectRoot) || !fs2.statSync(projectRoot).isDirectory()) {
    throw new Error(`\u76EE\u6807\u9879\u76EE\u76EE\u5F55\u4E0D\u5B58\u5728\u6216\u4E0D\u662F\u6587\u4EF6\u5939: ${projectRoot}`);
  }
  return {
    projectRoot,
    planDir: path2.join(projectRoot, PLAN_DIR_NAME)
  };
}
function ensureInsidePlanDir(planDir, targetFile) {
  const resolvedPlanDir = path2.resolve(planDir);
  const resolvedTarget = path2.resolve(targetFile);
  if (!resolvedTarget.startsWith(`${resolvedPlanDir}${path2.sep}`)) {
    throw new Error(`\u5B89\u5168\u6821\u9A8C\u5931\u8D25\uFF1A\u76EE\u6807\u8DEF\u5F84 ${resolvedTarget} \u4E0D\u5728 ${resolvedPlanDir} \u5185`);
  }
}
function sanitizeTitleForFilename(title) {
  const cleaned = title.replace(/[/\\:*?"<>|\r\n\t]+/g, "-").replace(/\s+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
  if (!cleaned) return "task";
  return Array.from(cleaned).slice(0, 40).join("");
}
function escapeYamlString(value) {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r?\n/g, " ");
}
function unquoteYamlValue(rawValue) {
  const trimmed = rawValue.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replace(/\\(["\\])/g, "$1");
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}
function normalizeTaskIds(primaryTaskId, taskIds) {
  const set = /* @__PURE__ */ new Set();
  const cleanPrimary = primaryTaskId.trim();
  if (cleanPrimary) set.add(cleanPrimary);
  if (Array.isArray(taskIds)) {
    for (const id of taskIds) {
      const clean = typeof id === "string" ? id.trim() : "";
      if (clean) set.add(clean);
    }
  }
  return Array.from(set);
}
function parseTaskIdsString(primaryTaskId, raw) {
  if (!raw || !raw.trim()) return normalizeTaskIds(primaryTaskId);
  return normalizeTaskIds(
    primaryTaskId,
    raw.split(",").map((s) => s.trim()).filter(Boolean)
  );
}
function parseRelatedTasksJson(raw) {
  if (!raw || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item) => Boolean(item) && typeof item === "object" && typeof item.taskId === "string" && typeof item.title === "string"
    );
  } catch {
    return [];
  }
}
function parseFrontmatter(content) {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) {
    return { meta: {}, body: content, hasFrontmatter: false };
  }
  const meta = {};
  for (const line of match[1].split(/\r?\n/)) {
    const idx = line.indexOf(":");
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const value = unquoteYamlValue(line.slice(idx + 1));
    meta[key] = value;
  }
  return { meta, body: match[2], hasFrontmatter: true };
}
function serializeFrontmatter(item) {
  const taskIds = normalizeTaskIds(item.taskId, item.taskIds);
  const relatedTasks = Array.isArray(item.relatedTasks) ? item.relatedTasks : [];
  const lines = [
    "---",
    `taskId: "${escapeYamlString(item.taskId)}"`,
    ...taskIds.length > 1 ? [`taskIds: "${escapeYamlString(taskIds.join(","))}"`] : [],
    ...relatedTasks.length > 0 ? [`relatedTasksJson: "${escapeYamlString(JSON.stringify(relatedTasks))}"`] : [],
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
    ...item.autoExecute ? ['autoExecute: "true"'] : [],
    `createdAt: "${escapeYamlString(item.createdAt)}"`,
    `updatedAt: "${escapeYamlString(item.updatedAt)}"`,
    "---"
  ];
  return lines.join("\n");
}
var PlanStore = class {
  /**
   * 扫描指定本地项目 teambitionPlan/ 目录下的全部计划文件
   * @param projectPath - 本地项目绝对路径
   * @returns 计划条目列表及已存在的 taskId 列表
   */
  listPlans(projectPath) {
    const { projectRoot, planDir } = resolveProjectAndPlanDir(projectPath);
    if (!fs2.existsSync(planDir)) {
      return {
        projectPath: projectRoot,
        planDir,
        plans: [],
        existingTaskIds: []
      };
    }
    const entries = fs2.readdirSync(planDir, { withFileTypes: true });
    const plans = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
      const filePath = path2.join(planDir, entry.name);
      ensureInsidePlanDir(planDir, filePath);
      try {
        const content = fs2.readFileSync(filePath, "utf8");
        const { meta, hasFrontmatter } = parseFrontmatter(content);
        const taskId = meta.taskId || entry.name.match(/^([0-9a-fA-F]{24})/)?.[1] || entry.name.replace(/\.md$/, "");
        const rawStatus = meta.planStatus;
        const planStatus = VALID_PLAN_STATUSES.has(rawStatus) ? rawStatus : "pending_review";
        const scope = meta.scope === "dual" ? "dual" : "single";
        const taskIds = parseTaskIdsString(taskId, meta.taskIds);
        const relatedTasks = parseRelatedTasksJson(meta.relatedTasksJson);
        const stat = fs2.statSync(filePath);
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
          priority: meta.priority || "\u666E\u901A",
          executor: meta.executor || "\u672A\u6307\u6D3E",
          planStatus,
          scope,
          companionProjectPath: meta.companionProjectPath || "",
          autoExecute: meta.autoExecute === "true",
          createdAt: meta.createdAt || stat.birthtime.toISOString(),
          updatedAt: meta.updatedAt || stat.mtime.toISOString(),
          fileName: entry.name,
          filePath
        });
      } catch (err) {
        console.error(`[teambition-plan-hub] \u8BFB\u53D6\u8BA1\u5212\u6587\u4EF6\u5931\u8D25 (${filePath}):`, err);
      }
    }
    plans.sort((a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0));
    const existingTaskIds = Array.from(
      new Set(plans.flatMap((p) => p.taskIds && p.taskIds.length > 0 ? p.taskIds : [p.taskId]))
    );
    return {
      projectPath: projectRoot,
      planDir,
      plans,
      existingTaskIds
    };
  }
  /**
   * 按 taskId 定位并读取单条本地计划的元数据与 Markdown 正文
   * @param projectPath - 本地项目绝对路径
   * @param taskId - Teambition 任务 ID
   * @returns 计划条目及正文内容
   */
  readPlan(projectPath, taskId) {
    const { plans } = this.listPlans(projectPath);
    const target = plans.find((p) => p.taskId === taskId || (p.taskIds || []).includes(taskId));
    if (!target) {
      throw new Error(`\u5728\u9879\u76EE ${projectPath} \u7684 ${PLAN_DIR_NAME}/ \u76EE\u5F55\u4E2D\u672A\u627E\u5230\u4EFB\u52A1 ${taskId} \u7684\u8BA1\u5212\u6587\u4EF6`);
    }
    const content = fs2.readFileSync(target.filePath, "utf8");
    const { body } = parseFrontmatter(content);
    return { plan: target, content, body };
  }
  /**
   * 在指定本地项目的 teambitionPlan/ 目录下创建或更新任务计划文件
   * @param input - 计划元数据与正文内容
   * @returns 保存后的计划条目信息（合并保存时附带被清理的冗余草稿文件名）
   */
  savePlan(input) {
    const { planDir } = resolveProjectAndPlanDir(input.projectPath);
    fs2.mkdirSync(planDir, { recursive: true });
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const currentPlans = this.listPlans(input.projectPath).plans;
    const taskIds = normalizeTaskIds(input.taskId, input.taskIds);
    const existing = currentPlans.find((p) => p.taskId === input.taskId) || currentPlans.find((p) => (p.taskIds || []).some((id) => taskIds.includes(id)));
    const safeTitle = sanitizeTitleForFilename(input.title);
    const isUpgradingDraftToMerged = Boolean(existing) && existing.planStatus === "draft" && (existing.taskIds?.length || 1) === 1 && taskIds.length > 1;
    const fileName = !isUpgradingDraftToMerged && existing?.fileName ? existing.fileName : `${input.taskId}-${safeTitle}.md`;
    const filePath = path2.join(planDir, fileName);
    ensureInsidePlanDir(planDir, filePath);
    const planStatus = input.planStatus && VALID_PLAN_STATUSES.has(input.planStatus) ? input.planStatus : existing?.planStatus || "pending_review";
    const scope = input.scope === "dual" || input.scope === "single" ? input.scope : existing?.scope || "single";
    const companionProjectPath = input.companionProjectPath !== void 0 ? input.companionProjectPath.trim() : existing?.companionProjectPath || "";
    const relatedTasks = input.relatedTasks !== void 0 ? input.relatedTasks : existing?.relatedTasks || [];
    const autoExecute = input.autoExecute !== void 0 ? Boolean(input.autoExecute) : Boolean(existing?.autoExecute);
    const metaItem = {
      taskId: input.taskId,
      taskIds,
      relatedTasks,
      projectId: input.projectId,
      projectName: input.projectName,
      title: input.title,
      taskUrl: `https://www.teambition.com/task/${input.taskId}`,
      tbStatusId: input.tbStatusId,
      tbStatusName: input.tbStatusName,
      priority: input.priority || "\u666E\u901A",
      executor: input.executor || "\u672A\u6307\u6D3E",
      planStatus,
      scope,
      companionProjectPath,
      autoExecute,
      createdAt: existing?.createdAt || now,
      updatedAt: now
    };
    const cleanBody = input.bodyMarkdown.replace(/^\s+/, "");
    const fullContent = `${serializeFrontmatter(metaItem)}

${cleanBody.endsWith("\n") ? cleanBody : `${cleanBody}
`}`;
    fs2.writeFileSync(filePath, fullContent, "utf8");
    const supersededFiles = [];
    if (isUpgradingDraftToMerged && existing && existing.filePath !== filePath && fs2.existsSync(existing.filePath)) {
      ensureInsidePlanDir(planDir, existing.filePath);
      fs2.unlinkSync(existing.filePath);
      supersededFiles.push(existing.fileName);
    }
    if (taskIds.length > 1) {
      const mergedSet = new Set(taskIds);
      for (const other of currentPlans) {
        if (other.filePath === filePath || other.planStatus !== "draft") continue;
        if (!fs2.existsSync(other.filePath)) continue;
        const otherIds = other.taskIds && other.taskIds.length > 0 ? other.taskIds : [other.taskId];
        if (otherIds.every((id) => mergedSet.has(id))) {
          ensureInsidePlanDir(planDir, other.filePath);
          fs2.unlinkSync(other.filePath);
          supersededFiles.push(other.fileName);
        }
      }
    }
    return {
      ...metaItem,
      fileName,
      filePath,
      ...supersededFiles.length > 0 ? { supersededFiles } : {}
    };
  }
  /**
   * 更新指定计划文件的 planStatus（保留用户手动修改过的正文内容，可选追加执行摘要）
   * @param projectPath - 本地项目绝对路径
   * @param taskId - 任务 ID
   * @param planStatus - 目标计划状态
   * @param executionSummary - 可选的执行与验证摘要
   * @returns 更新后的计划条目
   */
  setPlanStatus(projectPath, taskId, planStatus, executionSummary) {
    if (!VALID_PLAN_STATUSES.has(planStatus)) {
      throw new Error(`\u975E\u6CD5\u7684\u8BA1\u5212\u72B6\u6001: ${planStatus}`);
    }
    const { planDir } = resolveProjectAndPlanDir(projectPath);
    const { plan, body } = this.readPlan(projectPath, taskId);
    ensureInsidePlanDir(planDir, plan.filePath);
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const nextMeta = {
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
      updatedAt: now
    };
    let nextBody = body.trimEnd();
    if (executionSummary && executionSummary.trim()) {
      const sectionHeader = "## \u6267\u884C\u8BB0\u5F55\u4E0E\u53D8\u66F4\u6458\u8981";
      const summaryBlock = `${sectionHeader}

- **\u66F4\u65B0\u65F6\u95F4**\uFF1A${now}

${executionSummary.trim()}`;
      const existingIdx = nextBody.indexOf(sectionHeader);
      if (existingIdx >= 0) {
        nextBody = `${nextBody.slice(0, existingIdx).trimEnd()}

${summaryBlock}`;
      } else {
        nextBody = `${nextBody}

${summaryBlock}`;
      }
    }
    const fullContent = `${serializeFrontmatter(nextMeta)}

${nextBody}
`;
    fs2.writeFileSync(plan.filePath, fullContent, "utf8");
    return {
      ...nextMeta,
      fileName: plan.fileName,
      filePath: plan.filePath
    };
  }
  /**
   * 安全删除指定任务在目标项目 teambitionPlan/ 目录中的计划文件
   * @param projectPath - 本地项目绝对路径
   * @param taskId - 任务 ID
   * @returns 已删除的文件路径与文件名
   */
  deletePlan(projectPath, taskId) {
    const { planDir } = resolveProjectAndPlanDir(projectPath);
    const { plan } = this.readPlan(projectPath, taskId);
    ensureInsidePlanDir(planDir, plan.filePath);
    fs2.unlinkSync(plan.filePath);
    return {
      deleted: true,
      filePath: plan.filePath,
      fileName: plan.fileName
    };
  }
  /**
   * 检测目标项目 .gitignore 是否已忽略 /teambitionPlan/，若未忽略则按需追加
   * @param projectPath - 本地项目绝对路径
   * @param write - 为 true 时自动追加，为 false 时仅检测
   * @returns 检测或修改结果
   */
  ensurePlanGitignore(projectPath, write) {
    const { projectRoot } = resolveProjectAndPlanDir(projectPath);
    const gitignorePath = path2.join(projectRoot, ".gitignore");
    const existing = fs2.existsSync(gitignorePath) ? fs2.readFileSync(gitignorePath, "utf8") : "";
    const lines = existing.split(/\r?\n/).map((line) => line.trim());
    const hasRule = lines.some(
      (line) => line === `/${PLAN_DIR_NAME}/` || line === `${PLAN_DIR_NAME}/` || line === `/${PLAN_DIR_NAME}` || line === PLAN_DIR_NAME
    );
    if (hasRule || !write) {
      return { hasIgnoreRule: hasRule, updated: false, gitignorePath };
    }
    const prefix = existing && !existing.endsWith("\n") ? "\n" : "";
    const block = `${prefix}
# Teambition \u672C\u5730\u4EFB\u52A1\u8BA1\u5212\u76EE\u5F55
/${PLAN_DIR_NAME}/
`;
    fs2.writeFileSync(gitignorePath, `${existing}${block}`, "utf8");
    return { hasIgnoreRule: true, updated: true, gitignorePath };
  }
};

// server/teambition-bridge.ts
var IMAGE_EXTENSIONS = /* @__PURE__ */ new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".svg", ".avif"]);
var ALLOWED_IMAGE_HOST_SUFFIXES = [
  ".aliyuncs.com",
  ".teambition.net",
  ".teambition.com",
  ".alicdn.com",
  ".dingtalk.com"
];
var MAX_PROXY_IMAGE_BYTES = 6 * 1024 * 1024;
function decodeHtmlEntities(raw) {
  return raw.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
}
function inferAttachmentName(url, fallbackKey) {
  try {
    const parsed = new URL(url);
    const disp = parsed.searchParams.get("response-content-disposition") || "";
    const utf8Match = disp.match(/filename\*=UTF-8''([^;]+)/i);
    if (utf8Match?.[1]) {
      return decodeURIComponent(utf8Match[1]);
    }
    const plainMatch = disp.match(/filename="?([^";]+)"?/i);
    if (plainMatch?.[1]) {
      return decodeURIComponent(plainMatch[1]);
    }
    const pathName = parsed.pathname.split("/").filter(Boolean).pop();
    if (pathName) return decodeURIComponent(pathName);
  } catch {
  }
  if (fallbackKey) {
    const seg = fallbackKey.split("/").filter(Boolean).pop();
    if (seg) return seg;
  }
  return "\u672A\u547D\u540D\u9644\u4EF6";
}
function isImageFile(name, mimeType, url) {
  if (mimeType && mimeType.toLowerCase().startsWith("image/")) {
    return true;
  }
  const checkStr = `${name} ${url ? url.split("?")[0] : ""}`.toLowerCase();
  for (const ext of IMAGE_EXTENSIONS) {
    if (checkStr.includes(ext)) return true;
  }
  return false;
}
function guessImageMime(name) {
  const lower = name.toLowerCase();
  if (lower.includes(".jpg") || lower.includes(".jpeg")) return "image/jpeg";
  if (lower.includes(".gif")) return "image/gif";
  if (lower.includes(".webp")) return "image/webp";
  if (lower.includes(".svg")) return "image/svg+xml";
  if (lower.includes(".bmp")) return "image/bmp";
  if (lower.includes(".avif")) return "image/avif";
  return "image/png";
}
function normalizeUrlDedupKey(url) {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname}`;
  } catch {
    return url;
  }
}
function getPriorityWeight(priority) {
  const num = typeof priority === "number" ? priority : Number(priority);
  if (!Number.isFinite(num)) return -999;
  return num;
}
function sortTasksByPriorityAndCreated(tasks) {
  return [...tasks].sort((a, b) => {
    const weightDiff = getPriorityWeight(b.priority) - getPriorityWeight(a.priority);
    if (weightDiff !== 0) return weightDiff;
    const timeA = Date.parse(a.created || "") || 0;
    const timeB = Date.parse(b.created || "") || 0;
    return timeA - timeB;
  });
}
var PLATFORM_FIELD_CACHE_TTL_MS = 5 * 60 * 1e3;
var PLATFORM_VALUE_PATTERN = /^(pc|pc端|电脑端|web|手机|手机端|移动端|h5|小程序|app|双端|两端|全端)$/i;
function inferPlatformScope(labels) {
  if (labels.length === 0) return void 0;
  const joined = labels.join(" ").toLowerCase();
  if (/双端|两端|全端|both|all/.test(joined)) {
    return "dual";
  }
  const hasPc = labels.some((l) => /pc|电脑|桌面|web/i.test(l));
  const hasMobile = labels.some((l) => /手机|移动|h5|小程序|app/i.test(l));
  if (hasPc && hasMobile) {
    return "dual";
  }
  return "single";
}
function extractPlatformFromRawTask(raw, fieldMeta) {
  const customfields = Array.isArray(raw.customfields) ? raw.customfields : Array.isArray(raw.customFields) ? raw.customFields : [];
  const extractLabels = (cf) => {
    const rawVals = Array.isArray(cf.value) ? cf.value : cf.value ? [cf.value] : [];
    const labels = [];
    for (const v of rawVals) {
      if (typeof v === "string" && v.trim()) {
        labels.push(fieldMeta?.choices.get(v.trim()) || v.trim());
      } else if (v && typeof v === "object") {
        const obj = v;
        const idStr = typeof obj.id === "string" ? obj.id.trim() : "";
        const title = typeof obj.title === "string" && obj.title.trim() || typeof obj.value === "string" && obj.value.trim() || typeof obj.name === "string" && obj.name.trim() || (idStr ? fieldMeta?.choices.get(idStr) : "") || "";
        if (title) labels.push(title);
      }
    }
    return Array.from(new Set(labels));
  };
  let matchedLabels = [];
  if (fieldMeta?.cfId) {
    const matchedCf = customfields.find((cf) => String(cf.cfId ?? cf.id ?? "") === fieldMeta.cfId);
    if (matchedCf) {
      matchedLabels = extractLabels(matchedCf);
    }
  }
  if (matchedLabels.length === 0) {
    for (const cf of customfields) {
      const labels = extractLabels(cf);
      if (labels.length > 0 && labels.every((l) => PLATFORM_VALUE_PATTERN.test(l))) {
        matchedLabels = labels;
        break;
      }
    }
  }
  if (matchedLabels.length === 0) {
    return {};
  }
  return {
    platformName: matchedLabels.join(" / "),
    platformScope: inferPlatformScope(matchedLabels)
  };
}
function normalizeTask(raw, fieldMeta) {
  const id = String(raw.id ?? raw.taskId ?? "");
  const priorityNum = typeof raw.priority === "number" ? raw.priority : Number(raw.priority ?? 0);
  const priorityFallbackMap = {
    2: "\u975E\u5E38\u7D27\u6025",
    1: "\u7D27\u6025",
    0: "\u666E\u901A",
    [-10]: "\u8F83\u4F4E"
  };
  const priorityName = typeof raw.priorityName === "string" && raw.priorityName ? raw.priorityName : priorityFallbackMap[priorityNum] || `\u4F18\u5148\u7EA7(${priorityNum})`;
  const platform = extractPlatformFromRawTask(raw, fieldMeta);
  return {
    id,
    uniqueId: typeof raw.uniqueId === "number" ? raw.uniqueId : void 0,
    content: String(raw.content ?? ""),
    note: typeof raw.note === "string" ? raw.note : "",
    projectId: String(raw.projectId ?? ""),
    projectName: typeof raw.projectName === "string" ? raw.projectName : void 0,
    tfsId: String(raw.tfsId ?? ""),
    tfsName: typeof raw.tfsName === "string" ? raw.tfsName : void 0,
    sfcId: typeof raw.sfcId === "string" ? raw.sfcId : void 0,
    sfcName: typeof raw.sfcName === "string" ? raw.sfcName : void 0,
    priority: Number.isFinite(priorityNum) ? priorityNum : 0,
    priorityName,
    executorId: typeof raw.executorId === "string" ? raw.executorId : null,
    executorName: typeof raw.executorName === "string" ? raw.executorName : void 0,
    creatorName: typeof raw.creatorName === "string" ? raw.creatorName : void 0,
    involveMemberNames: Array.isArray(raw.involveMemberNames) ? raw.involveMemberNames.map(String) : void 0,
    tagNames: Array.isArray(raw.tagNames) ? raw.tagNames.map(String) : void 0,
    isDone: Boolean(raw.isDone),
    isArchived: Boolean(raw.isArchived),
    created: typeof raw.created === "string" ? raw.created : "",
    updated: typeof raw.updated === "string" ? raw.updated : "",
    dueDate: typeof raw.dueDate === "string" ? raw.dueDate : null,
    startDate: typeof raw.startDate === "string" ? raw.startDate : null,
    taskUrl: id ? `https://www.teambition.com/task/${id}` : "https://www.teambition.com/",
    ...platform.platformName ? { platformName: platform.platformName } : {},
    ...platform.platformScope ? { platformScope: platform.platformScope } : {}
  };
}
var TeambitionBridge = class {
  requestSeq = 1;
  platformFieldCache = /* @__PURE__ */ new Map();
  currentUserIdCache = /* @__PURE__ */ new Map();
  /**
   * 获取指定项目的自定义字段「端」元数据（带 5 分钟内存缓存）
   */
  async getProjectPlatformField(endpoint, token, projectId) {
    if (!projectId) return null;
    const cached = this.platformFieldCache.get(projectId);
    if (cached && Date.now() - cached.fetchedAt < PLATFORM_FIELD_CACHE_TTL_MS) {
      return cached.meta;
    }
    try {
      const res = await this.callTool(
        endpoint,
        token,
        "teambition.project.customfield-query",
        { projectId }
      );
      const fields = Array.isArray(res.result) ? res.result : [];
      const target = fields.find((f) => String(f.name ?? "").trim() === "\u7AEF");
      if (!target) {
        this.platformFieldCache.set(projectId, { meta: null, fetchedAt: Date.now() });
        return null;
      }
      const choices = /* @__PURE__ */ new Map();
      const rawChoices = Array.isArray(target.choices) ? target.choices : [];
      for (const ch of rawChoices) {
        if (ch && typeof ch === "object") {
          const obj = ch;
          const cid = typeof obj.id === "string" ? obj.id.trim() : "";
          const val = typeof obj.value === "string" && obj.value.trim() || typeof obj.title === "string" && obj.title.trim() || "";
          if (cid && val) choices.set(cid, val);
        }
      }
      const meta = {
        cfId: String(target.id ?? target._id ?? ""),
        choices
      };
      this.platformFieldCache.set(projectId, { meta, fetchedAt: Date.now() });
      return meta;
    } catch (err) {
      console.error("[teambition-plan-hub] \u67E5\u8BE2\u9879\u76EE\u81EA\u5B9A\u4E49\u5B57\u6BB5\u300C\u7AEF\u300D\u5931\u8D25:", err);
      return null;
    }
  }
  /**
   * 获取当前 Token 对应的 Teambition 用户 ID（仅回退过滤时按需调用，带缓存）
   */
  async getCurrentUserId(endpoint, token) {
    const key = `${endpoint}|${token.slice(-12)}`;
    const cached = this.currentUserIdCache.get(key);
    if (cached && Date.now() - cached.fetchedAt < PLATFORM_FIELD_CACHE_TTL_MS) {
      return cached.userId;
    }
    try {
      const meData = await this.callTool(
        endpoint,
        token,
        "teambition.user.me",
        {}
      );
      const userId = String(meData.userId ?? "");
      this.currentUserIdCache.set(key, { userId, fetchedAt: Date.now() });
      return userId;
    } catch {
      return "";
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
  async rpcRequest(endpoint, token, method, params) {
    if (!token.trim()) {
      throw new Error("\u5C1A\u672A\u914D\u7F6E Teambition \u4E2A\u4EBA User Token\uFF0C\u8BF7\u5148\u5728\u300C\u8BBE\u7F6E\u300D\u4E2D\u586B\u5165\u5E76\u4FDD\u5B58\u3002");
    }
    const reqId = this.requestSeq++;
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${token.trim()}`
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: reqId,
        method,
        params
      })
    });
    const rawText = await res.text();
    if (!res.ok) {
      throw new Error(`Teambition MCP \u8BF7\u6C42\u5931\u8D25 (HTTP ${res.status}): ${rawText.slice(0, 300)}`);
    }
    const contentType = res.headers.get("content-type") || "";
    let payload = null;
    if (contentType.includes("text/event-stream") || rawText.trimStart().startsWith("event:") || rawText.trimStart().startsWith("data:")) {
      const lines = rawText.split(/\r?\n/);
      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const jsonPart = line.slice(5).trim();
        if (!jsonPart || jsonPart === "[DONE]") continue;
        try {
          const parsed = JSON.parse(jsonPart);
          if (parsed.id === reqId || parsed.result || parsed.error) {
            payload = parsed;
          }
        } catch {
        }
      }
    } else {
      payload = JSON.parse(rawText);
    }
    if (!payload) {
      throw new Error(`\u65E0\u6CD5\u89E3\u6790 Teambition MCP \u54CD\u5E94: ${rawText.slice(0, 200)}`);
    }
    if (payload.error) {
      throw new Error(
        `Teambition MCP \u9519\u8BEF [${payload.error.code ?? "UNKNOWN"}]: ${payload.error.message ?? "\u672A\u77E5\u9519\u8BEF"}`
      );
    }
    if (!payload.result) {
      throw new Error("Teambition MCP \u8FD4\u56DE\u4E86\u7A7A\u7684 result \u5BF9\u8C61");
    }
    return payload.result;
  }
  /**
   * 调用指定的远端 Teambition MCP 工具并解包结果数据
   * @param endpoint - MCP 服务地址
   * @param token - User Token
   * @param toolName - 远端工具名称（如 teambition.project.query）
   * @param args - 工具入参
   * @returns 解包后的结构化数据对象
   */
  async callTool(endpoint, token, toolName, args = {}) {
    const result = await this.rpcRequest(endpoint, token, "tools/call", {
      name: toolName,
      arguments: args
    });
    if (result.isError) {
      const msg = result.content?.[0]?.text || JSON.stringify(result.structuredContent || result);
      throw new Error(`\u5DE5\u5177 ${toolName} \u6267\u884C\u5931\u8D25: ${msg}`);
    }
    if (result.structuredContent !== void 0 && result.structuredContent !== null) {
      return result.structuredContent;
    }
    const text = result.content?.[0]?.text;
    if (typeof text === "string" && text.trim()) {
      try {
        return JSON.parse(text);
      } catch {
        return { text };
      }
    }
    return {};
  }
  /**
   * 测试当前 User Token 的连通性，并返回用户身份及可用工具数量
   * @param endpoint - MCP 服务地址
   * @param token - User Token
   * @returns 连通性测试结果
   */
  async testConnection(endpoint, token) {
    try {
      const [meData, listRes] = await Promise.all([
        this.callTool(
          endpoint,
          token,
          "teambition.user.me",
          {}
        ),
        this.rpcRequest(endpoint, token, "tools/list", {})
      ]);
      const tools = Array.isArray(listRes.tools) ? listRes.tools : [];
      return {
        ok: true,
        user: {
          userId: String(meData.userId ?? ""),
          orgId: String(meData.orgId ?? ""),
          name: String(meData.name ?? "")
        },
        toolCount: tools.length,
        sampleTools: tools.slice(0, 12).map((t) => t.name)
      };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err)
      };
    }
  }
  /**
   * 列出当前用户可见的 Teambition 项目
   * @param endpoint - MCP 服务地址
   * @param token - User Token
   * @param params - 筛选与分页条件
   * @returns 项目列表与下一页游标
   */
  async listProjects(endpoint, token, params = {}) {
    const keyword = params.keyword?.trim() || "";
    const pageSize = params.pageSize ?? 50;
    const args = {
      pageSize
    };
    if (params.pageToken) {
      args.pageToken = params.pageToken;
    }
    if (keyword) {
      const escaped = keyword.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
      args.tql = `name ~ "${escaped}" ORDER BY updated DESC`;
    } else {
      args.my = params.myOnly !== false;
      args.sort = "updated:desc";
    }
    const res = await this.callTool(endpoint, token, "teambition.project.query", args);
    const rawList = Array.isArray(res.result) ? res.result : [];
    const projects = rawList.filter((item) => !item.isArchived).map((item) => ({
      id: String(item.id ?? ""),
      name: String(item.name ?? ""),
      description: typeof item.description === "string" ? item.description : "",
      organizationId: String(item.organizationId ?? ""),
      isArchived: Boolean(item.isArchived),
      isSuspended: Boolean(item.isSuspended),
      uniqueIdPrefix: typeof item.uniqueIdPrefix === "string" ? item.uniqueIdPrefix : "",
      created: typeof item.created === "string" ? item.created : "",
      updated: typeof item.updated === "string" ? item.updated : ""
    }));
    return {
      projects,
      nextPageToken: typeof res.nextPageToken === "string" ? res.nextPageToken : ""
    };
  }
  /**
   * 查询指定项目的全部有效工作流状态
   * @param endpoint - MCP 服务地址
   * @param token - User Token
   * @param projectId - Teambition 项目 ID
   * @returns 按 pos 升序排列的工作流状态数组
   */
  async listProjectStatuses(endpoint, token, projectId) {
    const res = await this.callTool(
      endpoint,
      token,
      "teambition.project.tfs-query",
      { projectId }
    );
    const rawList = Array.isArray(res.result) ? res.result : [];
    return rawList.filter((item) => !item.isDeleted).map((item) => ({
      id: String(item.id ?? ""),
      name: String(item.name ?? ""),
      kind: String(item.kind ?? "unset"),
      taskflowId: String(item.taskflowId ?? ""),
      taskflowName: typeof item.taskflowName === "string" ? item.taskflowName : void 0,
      pos: typeof item.pos === "number" ? item.pos : 0,
      rejectStatusIds: Array.isArray(item.rejectStatusIds) ? item.rejectStatusIds.map(String) : [],
      isDeleted: Boolean(item.isDeleted)
    })).sort((a, b) => a.pos - b.pos);
  }
  /**
   * 拉取并筛选指定项目任务（单选状态时优先用 TQL 精确查询含已完成任务，默认每页 10 条）
   * @param endpoint - MCP 服务地址
   * @param token - User Token
   * @param params - 筛选与分页参数
   * @returns 当前页任务、总匹配数与过滤详情
   */
  async queryProjectTasks(endpoint, token, params) {
    const page = Math.max(1, params.page ?? 1);
    const pageSize = Math.max(1, Math.min(50, params.pageSize ?? 10));
    const unfinished = params.unfinished !== false;
    const assignedToMe = Boolean(params.assignedToMe);
    const unassigned = Boolean(params.unassigned);
    const statusIds = (params.statusIds || []).filter(Boolean);
    const statusIdSet = new Set(statusIds);
    const keyword = (params.keyword || "").trim().toLowerCase();
    const excludeSet = new Set((params.excludeTaskIds || []).filter(Boolean));
    const platformFieldMeta = await this.getProjectPlatformField(endpoint, token, params.projectId);
    let execTqlClause = "";
    if (assignedToMe && unassigned) {
      execTqlClause = "(executorId = me() OR executorId = null)";
    } else if (assignedToMe) {
      execTqlClause = "executorId = me()";
    } else if (unassigned) {
      execTqlClause = "executorId = null";
    }
    const collected = [];
    let nextPageToken = "";
    const maxPages = 5;
    const tqlParts = [];
    if (statusIds.length === 1) {
      const escapedStatus = statusIds[0].replace(/\\/g, "\\\\").replace(/"/g, '\\"');
      tqlParts.push(`tfsId = "${escapedStatus}"`);
    } else if (unassigned && unfinished) {
      tqlParts.push("isDone = false");
    }
    if (execTqlClause) {
      tqlParts.push(execTqlClause);
    }
    let useTql = statusIds.length === 1 || unassigned;
    let usedFallback = false;
    for (let round = 0; round < maxPages; round += 1) {
      let args;
      if (useTql && tqlParts.length > 0) {
        args = {
          projectId: params.projectId,
          tql: tqlParts.join(" AND "),
          pageSize: 50,
          enrichFields: "all"
        };
      } else {
        args = {
          projectId: params.projectId,
          unfinished,
          assignedToMe: assignedToMe && !unassigned,
          pageSize: 50,
          enrichFields: "all"
        };
      }
      if (nextPageToken) {
        args.pageToken = nextPageToken;
      }
      let res;
      try {
        res = await this.callTool(endpoint, token, "teambition.project.task-query", args);
      } catch (err) {
        if (useTql && round === 0) {
          console.error("[teambition-plan-hub] TQL \u67E5\u8BE2\u5931\u8D25\uFF0C\u56DE\u9000\u5E38\u89C4\u67E5\u8BE2:", err);
          useTql = false;
          usedFallback = true;
          nextPageToken = "";
          res = await this.callTool(endpoint, token, "teambition.project.task-query", {
            projectId: params.projectId,
            unfinished,
            assignedToMe: assignedToMe && !unassigned,
            pageSize: 50,
            enrichFields: "all"
          });
        } else {
          throw err;
        }
      }
      const items = Array.isArray(res.result) ? res.result : [];
      for (const raw of items) {
        if (!raw.isArchived) {
          collected.push(normalizeTask(raw, platformFieldMeta));
        }
      }
      nextPageToken = typeof res.nextPageToken === "string" ? res.nextPageToken : "";
      if (!nextPageToken || items.length === 0) break;
    }
    const needLocalExecFilter = usedFallback && (assignedToMe || unassigned);
    const myUserId = needLocalExecFilter ? await this.getCurrentUserId(endpoint, token) : "";
    const filtered = collected.filter((task) => {
      if (statusIdSet.size > 0 && !statusIdSet.has(task.tfsId)) {
        return false;
      }
      if (needLocalExecFilter) {
        const isMine = assignedToMe && Boolean(myUserId) && task.executorId === myUserId;
        const isUnassigned = unassigned && !task.executorId;
        if (!isMine && !isUnassigned) return false;
      }
      if (keyword) {
        const haystack = `${task.content} ${task.note} ${task.uniqueId ?? ""}`.toLowerCase();
        if (!haystack.includes(keyword)) return false;
      }
      if (params.hideExisting && excludeSet.has(task.id)) {
        return false;
      }
      return true;
    });
    const sorted = sortTasksByPriorityAndCreated(filtered);
    const start = (page - 1) * pageSize;
    const pageItems = sorted.slice(start, start + pageSize);
    return {
      tasks: pageItems,
      totalMatched: sorted.length,
      page,
      pageSize,
      hasMore: start + pageSize < sorted.length,
      scannedCount: collected.length
    };
  }
  /**
   * 按 taskId 查询单条任务的完整详情
   * @param endpoint - MCP 服务地址
   * @param token - User Token
   * @param taskId - Teambition 任务 ID
   * @returns 标准化后的任务详情
   */
  async getTaskDetail(endpoint, token, taskId) {
    const res = await this.callTool(endpoint, token, "teambition.task.query", {
      taskId,
      enrichFields: "all"
    });
    let target;
    if (Array.isArray(res.result)) {
      target = res.result.find((item) => String(item.id ?? item.taskId) === taskId) || res.result[0];
    } else if (res.result && typeof res.result === "object") {
      target = res.result;
    } else if (res.id || res.taskId) {
      target = res;
    }
    if (!target) {
      throw new Error(`\u672A\u627E\u5230\u4EFB\u52A1 ${taskId} \u7684\u8BE6\u60C5\u6570\u636E`);
    }
    const targetProjectId = String(target.projectId ?? "");
    const platformFieldMeta = targetProjectId ? await this.getProjectPlatformField(endpoint, token, targetProjectId) : null;
    return normalizeTask(target, platformFieldMeta);
  }
  /**
   * 获取指定任务当前可流转的工作流状态列表
   * @param endpoint - MCP 服务地址
   * @param token - User Token
   * @param taskId - Teambition 任务 ID
   * @param projectId - 项目 ID（可选，用于兜底查询）
   * @returns 当前状态与可流转状态列表
   */
  async getAvailableTaskStatuses(endpoint, token, taskId, projectId) {
    try {
      const res = await this.callTool(endpoint, token, "teambition.task.tfs-available", { taskId });
      const currentStatus = res.currentStatus ? {
        id: String(res.currentStatus.id ?? ""),
        name: String(res.currentStatus.name ?? ""),
        kind: String(res.currentStatus.kind ?? "unset"),
        taskflowId: String(res.currentStatus.taskflowId ?? ""),
        pos: typeof res.currentStatus.pos === "number" ? res.currentStatus.pos : 0,
        rejectStatusIds: [],
        isDeleted: false
      } : null;
      const list = (Array.isArray(res.result) ? res.result : []).filter((item) => !item.isDeleted).map((item) => ({
        id: String(item.id ?? ""),
        name: String(item.name ?? ""),
        kind: String(item.kind ?? "unset"),
        taskflowId: String(item.taskflowId ?? ""),
        pos: typeof item.pos === "number" ? item.pos : 0,
        rejectStatusIds: [],
        isDeleted: false
      })).sort((a, b) => a.pos - b.pos);
      if (list.length > 0) {
        return { currentStatus, availableStatuses: list };
      }
    } catch (err) {
      console.error("[teambition-plan-hub] tfs-available \u67E5\u8BE2\u5931\u8D25\uFF0C\u5C1D\u8BD5\u56DE\u9000\u9879\u76EE\u5DE5\u4F5C\u6D41:", err);
    }
    const detail = await this.getTaskDetail(endpoint, token, taskId);
    const resolvedProjectId = projectId || detail.projectId;
    const allStatuses = await this.listProjectStatuses(endpoint, token, resolvedProjectId);
    const current = allStatuses.find((s) => s.id === detail.tfsId) || null;
    const sameFlow = current ? allStatuses.filter((s) => s.taskflowId === current.taskflowId && s.id !== current.id) : allStatuses;
    return {
      currentStatus: current,
      availableStatuses: sameFlow
    };
  }
  /**
   * 修改 Teambition 任务工作流状态，并立即回查校验状态是否已生效
   * @param endpoint - MCP 服务地址
   * @param token - User Token
   * @param params - 状态修改参数
   * @returns 更新后的最新任务详情
   */
  async updateTaskStatus(endpoint, token, params) {
    const args = {
      taskId: params.taskId,
      taskflowstatusId: params.targetStatusId
    };
    if (params.updateNote && params.updateNote.trim()) {
      args.tfsUpdateNote = params.updateNote.trim();
    }
    await this.callTool(endpoint, token, "teambition.task.update-status", args);
    const latestTask = await this.getTaskDetail(endpoint, token, params.taskId);
    if (latestTask.tfsId !== params.targetStatusId) {
      throw new Error(
        `\u8FDC\u7AEF\u56DE\u67E5\u6821\u9A8C\u672A\u901A\u8FC7\uFF1A\u9884\u671F\u72B6\u6001 ID \u4E3A ${params.targetStatusId}\uFF0C\u5B9E\u9645\u4ECD\u4E3A ${latestTask.tfsName || latestTask.tfsId}`
      );
    }
    let commentPosted = false;
    let commentError;
    if (params.addComment && params.addComment.trim()) {
      try {
        await this.callTool(endpoint, token, "teambition.task.comment", {
          taskId: params.taskId,
          content: params.addComment.trim(),
          renderMode: "markdown"
        });
        commentPosted = true;
      } catch (err) {
        commentError = err instanceof Error ? err.message : String(err);
      }
    }
    return { updatedTask: latestTask, commentPosted, commentError };
  }
  /**
   * 获取任务完整详情、备注图片/附件、评论与子任务列表（用于面板「查看详情」与智能体生成计划）
   * @param endpoint - MCP 服务地址
   * @param token - User Token
   * @param taskId - Teambition 任务 ID
   * @returns 主任务详情、子任务数组、图片与附件列表及评论列表
   */
  async getTaskFullDetail(endpoint, token, taskId) {
    const task = await this.getTaskDetail(endpoint, token, taskId);
    const [subRes, htmlRes, activityRes, linkRes] = await Promise.allSettled([
      this.callTool(
        endpoint,
        token,
        "teambition.task.query",
        { parentTaskId: taskId, enrichFields: "all" }
      ),
      this.callTool(
        endpoint,
        token,
        "teambition.task.html-show",
        { taskId, note: true }
      ),
      this.callTool(
        endpoint,
        token,
        "teambition.task.activity",
        {
          taskId,
          actions: "comment",
          includeFileDetails: true,
          includeRtfHtml: true,
          pageSize: 20
        }
      ),
      this.callTool(
        endpoint,
        token,
        "teambition.task.objectlink-query",
        { taskId }
      )
    ]);
    let subtasks = [];
    if (subRes.status === "fulfilled") {
      const rawSubs = Array.isArray(subRes.value.result) ? subRes.value.result : [];
      subtasks = rawSubs.filter((item) => !item.isArchived).map((item) => normalizeTask(item));
    }
    const attachments = [];
    const seenUrls = /* @__PURE__ */ new Set();
    let attSeq = 1;
    const pushAttachment = (item) => {
      const cleanUrl = decodeHtmlEntities(item.url).trim();
      if (!cleanUrl) return;
      const dedupKey = normalizeUrlDedupKey(cleanUrl);
      if (seenUrls.has(dedupKey)) return;
      seenUrls.add(dedupKey);
      attachments.push({
        ...item,
        id: `att-${attSeq++}`,
        url: cleanUrl
      });
    };
    if (htmlRes.status === "fulfilled") {
      const first = Array.isArray(htmlRes.value.result) ? htmlRes.value.result[0] : void 0;
      if (first && typeof first === "object") {
        if (typeof first.rtfValueToken === "string" && first.rtfValueToken.trim()) {
          try {
            const parsedToken = JSON.parse(first.rtfValueToken);
            if (parsedToken.attachments && typeof parsedToken.attachments === "object") {
              for (const [key, signedUrl] of Object.entries(parsedToken.attachments)) {
                if (typeof signedUrl !== "string" || !signedUrl) continue;
                const name = inferAttachmentName(signedUrl, key);
                pushAttachment({
                  name,
                  url: signedUrl,
                  kind: isImageFile(name, void 0, signedUrl) ? "image" : "file",
                  source: "note"
                });
              }
            }
          } catch (err) {
            console.error("[teambition-plan-hub] \u89E3\u6790 rtfValueToken \u5931\u8D25:", err);
          }
        }
        if (typeof first.html === "string" && first.html) {
          const imgRegex = /<img[^>]+src="([^"]+)"/gi;
          let match;
          while ((match = imgRegex.exec(first.html)) !== null) {
            const url = decodeHtmlEntities(match[1]);
            const name = inferAttachmentName(url);
            pushAttachment({
              name,
              url,
              kind: "image",
              source: "note"
            });
          }
        }
      }
    }
    const comments = [];
    if (activityRes.status === "fulfilled") {
      const actList = Array.isArray(activityRes.value.result) ? activityRes.value.result : [];
      for (const act of actList) {
        if (act.action !== "comment") continue;
        const parsed = act.parsedContent && typeof act.parsedContent === "object" ? act.parsedContent : {};
        const commentText = typeof parsed.comment === "string" && parsed.comment || typeof parsed.content === "string" && parsed.content || typeof act.message === "string" && act.message || "";
        const author = typeof act.creatorName === "string" && act.creatorName || (typeof act.message === "string" ? act.message.split(" ")[0] : "") || "\u6210\u5458";
        const commentAtts = [];
        const rawFiles = Array.isArray(act.fileDetails) ? act.fileDetails : Array.isArray(parsed.files) ? parsed.files : [];
        for (const f of rawFiles) {
          if (!f || typeof f !== "object") continue;
          const fileObj = f;
          const fileUrl = typeof fileObj.downloadUrl === "string" && fileObj.downloadUrl || typeof fileObj.url === "string" && fileObj.url || typeof fileObj.thumbnail === "string" && fileObj.thumbnail || "";
          if (!fileUrl) continue;
          const name = typeof fileObj.fileName === "string" && fileObj.fileName || typeof fileObj.name === "string" && fileObj.name || inferAttachmentName(fileUrl);
          const mimeType = typeof fileObj.fileType === "string" ? fileObj.fileType : void 0;
          const size = typeof fileObj.fileSize === "number" ? fileObj.fileSize : void 0;
          const kind = isImageFile(name, mimeType, fileUrl) ? "image" : "file";
          const attItem = {
            id: `att-c-${attSeq++}`,
            name,
            url: decodeHtmlEntities(fileUrl),
            kind,
            source: "comment",
            size,
            mimeType
          };
          commentAtts.push(attItem);
          pushAttachment({ name, url: fileUrl, kind, source: "comment", size, mimeType });
        }
        if (typeof act.rtfHtml === "string" && act.rtfHtml) {
          const imgRegex = /<img[^>]+src="([^"]+)"/gi;
          let m;
          while ((m = imgRegex.exec(act.rtfHtml)) !== null) {
            const url = decodeHtmlEntities(m[1]);
            const name = inferAttachmentName(url);
            commentAtts.push({
              id: `att-c-${attSeq++}`,
              name,
              url,
              kind: "image",
              source: "comment"
            });
            pushAttachment({ name, url, kind: "image", source: "comment" });
          }
        }
        comments.push({
          id: String(act.id ?? `comment-${comments.length + 1}`),
          author,
          content: commentText,
          createdAt: typeof act.createTime === "string" ? act.createTime : "",
          attachments: commentAtts
        });
      }
    }
    if (linkRes.status === "fulfilled") {
      const links = Array.isArray(linkRes.value.result) ? linkRes.value.result : [];
      for (const link of links) {
        if (!link || typeof link !== "object") continue;
        const obj = link;
        const url = typeof obj.url === "string" && obj.url || typeof obj.link === "string" && obj.link || "";
        if (!url) continue;
        const name = typeof obj.title === "string" && obj.title || typeof obj.name === "string" && obj.name || inferAttachmentName(url);
        pushAttachment({
          name,
          url,
          kind: isImageFile(name, void 0, url) ? "image" : "link",
          source: "objectlink"
        });
      }
    }
    return { task, subtasks, attachments, comments };
  }
  /**
   * 安全代理下载 Teambition/OSS 图片并转换为 Base64 Data URL（绕开 MCP App 默认严格 CSP 外链限制）
   * @param rawUrl - 原始带签名的图片 URL
   * @returns Base64 Data URL、MIME 类型与字节大小
   */
  async fetchImageAsDataUrl(rawUrl) {
    let parsed;
    try {
      parsed = new URL(rawUrl.trim());
    } catch {
      throw new Error("\u65E0\u6548\u7684\u56FE\u7247\u5730\u5740");
    }
    if (parsed.protocol !== "https:") {
      throw new Error("\u5B89\u5168\u6821\u9A8C\u62D2\u7EDD\uFF1A\u4EC5\u5141\u8BB8\u901A\u8FC7 HTTPS \u52A0\u8F7D\u8FDC\u7AEF\u56FE\u7247");
    }
    const host = parsed.hostname.toLowerCase();
    const allowed = ALLOWED_IMAGE_HOST_SUFFIXES.some(
      (suffix) => host === suffix.slice(1) || host.endsWith(suffix)
    );
    if (!allowed) {
      throw new Error(`\u5B89\u5168\u6821\u9A8C\u62D2\u7EDD\uFF1A\u4E0D\u5141\u8BB8\u4EE3\u7406\u5916\u90E8\u57DF\u540D ${host}`);
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15e3);
    try {
      const res = await fetch(parsed.toString(), { signal: controller.signal });
      if (!res.ok) {
        throw new Error(`\u4E0B\u8F7D\u56FE\u7247\u5931\u8D25 (HTTP ${res.status})`);
      }
      const rawMime = (res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
      const mimeType = rawMime.startsWith("image/") ? rawMime : guessImageMime(inferAttachmentName(parsed.toString()));
      const contentLen = Number(res.headers.get("content-length") || 0);
      if (contentLen > MAX_PROXY_IMAGE_BYTES) {
        throw new Error("\u56FE\u7247\u4F53\u79EF\u8D85\u8FC7 6 MB\uFF0C\u8BF7\u70B9\u51FB\u300C\u6D4F\u89C8\u5668\u6253\u5F00\u300D\u67E5\u770B\u539F\u56FE");
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.byteLength > MAX_PROXY_IMAGE_BYTES) {
        throw new Error("\u56FE\u7247\u4F53\u79EF\u8D85\u8FC7 6 MB\uFF0C\u8BF7\u70B9\u51FB\u300C\u6D4F\u89C8\u5668\u6253\u5F00\u300D\u67E5\u770B\u539F\u56FE");
      }
      return {
        dataUrl: `data:${mimeType};base64,${buf.toString("base64")}`,
        mimeType,
        byteLength: buf.byteLength
      };
    } finally {
      clearTimeout(timer);
    }
  }
  /**
   * 批量修改多条任务的工作流状态，逐条回查校验并汇总成功/失败结果
   * @param endpoint - MCP 服务地址
   * @param token - User Token
   * @param params - 批量更新参数（taskIds、目标状态 ID、可选流转备注）
   * @returns 批量更新统计与单条失败明细
   */
  async batchUpdateTaskStatus(endpoint, token, params) {
    const uniqueIds = Array.from(new Set(params.taskIds.map((id) => id.trim()).filter(Boolean)));
    const succeededIds = [];
    const failedItems = [];
    for (const taskId of uniqueIds) {
      try {
        await this.updateTaskStatus(endpoint, token, {
          taskId,
          targetStatusId: params.targetStatusId,
          updateNote: params.updateNote
        });
        succeededIds.push(taskId);
      } catch (err) {
        failedItems.push({
          taskId,
          error: err instanceof Error ? err.message : String(err)
        });
      }
    }
    return {
      total: uniqueIds.length,
      succeededIds,
      failedItems
    };
  }
};

// server/index.ts
var APP_RESOURCE_URI = "ui://teambition-plan-hub/app-v15.html";
function isExistingDir2(dirPath) {
  try {
    const trimmed = dirPath.trim();
    if (!trimmed || !path3.isAbsolute(trimmed)) return false;
    return fs3.existsSync(trimmed) && fs3.statSync(trimmed).isDirectory();
  } catch {
    return false;
  }
}
var configStore = new ConfigStore(resolveDataDir());
var planStore = new PlanStore();
var tbBridge = new TeambitionBridge();
function loadAppHtml() {
  const customPath = process.env.TEAMBITION_HUB_APP_HTML?.trim();
  const htmlPath = customPath || path3.resolve(getPluginRoot(), "dist", "ui", "index.html");
  if (!fs3.existsSync(htmlPath)) {
    return `<!doctype html><html><body style="font-family:sans-serif;padding:24px;"><h3>UI \u5C1A\u672A\u6784\u5EFA</h3><p>\u672A\u627E\u5230\u6587\u4EF6: ${htmlPath}</p></body></html>`;
  }
  return fs3.readFileSync(htmlPath, "utf8");
}
function okResult(summary, data) {
  return {
    content: [{ type: "text", text: summary }],
    structuredContent: data
  };
}
function errorResult(err) {
  const message = err instanceof Error ? err.message : String(err);
  return {
    isError: true,
    content: [{ type: "text", text: message }],
    structuredContent: { ok: false, error: message }
  };
}
function createServer() {
  const server = new McpServer({
    name: "teambition-plan-hub",
    version: "1.0.0"
  });
  registerAppResource(
    server,
    "Teambition \u8BA1\u5212\u9762\u677F",
    APP_RESOURCE_URI,
    {
      description: "Teambition \u4EFB\u52A1\u7B5B\u9009\u3001\u672C\u5730\u8BA1\u5212\u7BA1\u7406\u4E0E\u72B6\u6001\u540C\u6B65\u9762\u677F",
      mimeType: RESOURCE_MIME_TYPE,
      _meta: {
        ui: {
          prefersBorder: false
        }
      }
    },
    async () => ({
      contents: [
        {
          uri: APP_RESOURCE_URI,
          mimeType: RESOURCE_MIME_TYPE,
          text: loadAppHtml(),
          _meta: {
            ui: {
              prefersBorder: false
            }
          }
        }
      ]
    })
  );
  registerAppTool(
    server,
    "open_teambition_hub",
    {
      title: "Teambition \u8BA1\u5212",
      description: "\u6253\u5F00 Teambition \u8BA1\u5212\u8054\u52A8\u9762\u677F\uFF0C\u7528\u4E8E\u7B5B\u9009\u9879\u76EE\u4E0E\u4EFB\u52A1\u3001\u5C06\u8BA1\u5212\u751F\u6210\u5230\u6307\u5B9A\u672C\u5730\u9879\u76EE\u7684 teambitionPlan/ \u76EE\u5F55\u3001\u5BA1\u67E5\u4E0E\u6267\u884C\u8BA1\u5212\uFF0C\u5E76\u5728\u4EBA\u5DE5\u9A8C\u6536\u540E\u624B\u52A8\u66F4\u65B0 Teambition \u4EFB\u52A1\u72B6\u6001\u3002",
      inputSchema: {
        projectPath: z.string().optional().describe("\u9ED8\u8BA4\u9009\u4E2D\u7684\u672C\u5730\u9879\u76EE\u7EDD\u5BF9\u8DEF\u5F84\uFF08\u53EF\u9009\uFF09"),
        tbProjectId: z.string().optional().describe("\u9ED8\u8BA4\u9009\u4E2D\u7684 Teambition \u9879\u76EE ID\uFF08\u53EF\u9009\uFF09"),
        tab: z.enum(["tasks", "plans", "settings"]).optional().describe("\u9ED8\u8BA4\u6FC0\u6D3B\u7684\u9762\u677F\u6807\u7B7E\u9875")
      },
      _meta: {
        ui: {
          resourceUri: APP_RESOURCE_URI,
          visibility: ["model", "app"]
        },
        "com.google.antigravity/ui": {
          entrypoints: [
            { type: "aux_pane", title: "Teambition \u8BA1\u5212" },
            { type: "global", title: "Teambition \u8BA1\u5212" }
          ]
        }
      }
    },
    async (args) => {
      try {
        const settings = configStore.getMaskedSettings();
        const defaultProjectPath = settings.localProjects.find((p) => p.exists !== false)?.path || settings.localProjects[0]?.path || "";
        const initialProjectPath = args.projectPath?.trim() || defaultProjectPath;
        let initialPlans = null;
        if (initialProjectPath) {
          try {
            initialPlans = planStore.listPlans(initialProjectPath);
          } catch {
            initialPlans = null;
          }
        }
        return okResult(
          `\u5DF2\u6253\u5F00 Teambition \u8BA1\u5212\u8054\u52A8\u9762\u677F\uFF08\u5DF2\u914D\u7F6E ${settings.localProjects.length} \u4E2A\u672C\u5730\u9879\u76EE\uFF0CToken ${settings.hasToken ? "\u5DF2\u914D\u7F6E" : "\u672A\u914D\u7F6E"}\uFF09\u3002`,
          {
            settings,
            initialTab: args.tab || "tasks",
            initialProjectPath,
            initialTbProjectId: args.tbProjectId || "",
            initialPlans
          }
        );
      } catch (err) {
        return errorResult(err);
      }
    }
  );
  registerAppTool(
    server,
    "get_teambition_task_detail",
    {
      title: "\u83B7\u53D6 Teambition \u4EFB\u52A1\u8BE6\u60C5",
      description: "\u6839\u636E taskId \u4ECE Teambition \u83B7\u53D6\u5B8C\u6574\u4EFB\u52A1\u6807\u9898\u3001\u63CF\u8FF0\u3001\u72B6\u6001\u3001\u4F18\u5148\u7EA7\u3001\u6807\u7B7E\u53CA\u94FE\u63A5\u3002",
      inputSchema: {
        taskId: z.string().min(1).describe("Teambition \u4EFB\u52A1 ID")
      },
      _meta: {
        ui: { visibility: ["model", "app"] }
      }
    },
    async ({ taskId }) => {
      try {
        const cfg = configStore.getConfig();
        const detail = await tbBridge.getTaskFullDetail(
          cfg.teambitionEndpoint,
          cfg.teambitionToken,
          taskId
        );
        return okResult(
          `\u4EFB\u52A1 ${detail.task.id}\uFF08${detail.task.content}\uFF09\u8BE6\u60C5\u83B7\u53D6\u6210\u529F\uFF08\u542B ${detail.attachments.length} \u4E2A\u56FE\u7247/\u9644\u4EF6\uFF0C${detail.comments.length} \u6761\u8BC4\u8BBA\uFF09\u3002`,
          detail
        );
      } catch (err) {
        return errorResult(err);
      }
    }
  );
  registerAppTool(
    server,
    "list_project_plans",
    {
      title: "\u5217\u51FA\u672C\u5730\u9879\u76EE\u8BA1\u5212",
      description: "\u626B\u63CF\u6307\u5B9A\u672C\u5730\u9879\u76EE\u6839\u76EE\u5F55\u4E0B\u7684 teambitionPlan/*.md \u6587\u4EF6\uFF0C\u8FD4\u56DE\u8BA1\u5212\u5217\u8868\u53CA existingTaskIds \u7528\u4E8E\u53BB\u91CD\u3002",
      inputSchema: {
        projectPath: z.string().min(1).describe("\u672C\u5730\u9879\u76EE\u6839\u76EE\u5F55\u7EDD\u5BF9\u8DEF\u5F84")
      },
      _meta: {
        ui: { visibility: ["model", "app"] }
      }
    },
    async ({ projectPath }) => {
      try {
        const res = planStore.listPlans(projectPath);
        return okResult(
          `\u9879\u76EE ${res.projectPath} \u4E0B\u5171\u6709 ${res.plans.length} \u4EFD\u8BA1\u5212\u3002`,
          res
        );
      } catch (err) {
        return errorResult(err);
      }
    }
  );
  registerAppTool(
    server,
    "save_project_plan",
    {
      title: "\u4FDD\u5B58\u8BA1\u5212\u5230\u76EE\u6807\u9879\u76EE",
      description: "\u5728\u6307\u5B9A\u672C\u5730\u9879\u76EE\u7684 teambitionPlan/ \u76EE\u5F55\u4E0B\u521B\u5EFA\u6216\u66F4\u65B0\u4EFB\u52A1\u8BA1\u5212\u6587\u4EF6\uFF08\u81EA\u52A8\u751F\u6210\u6807\u51C6 Frontmatter \u4E0E\u5B89\u5168\u6587\u4EF6\u540D\uFF09\u3002",
      inputSchema: {
        projectPath: z.string().min(1).describe("\u76EE\u6807\u672C\u5730\u9879\u76EE\u6839\u76EE\u5F55\u7EDD\u5BF9\u8DEF\u5F84"),
        taskId: z.string().min(1).describe("\u4E3B\u5173\u8054 Teambition \u4EFB\u52A1 ID"),
        taskIds: z.array(z.string().min(1)).optional().describe("\u5408\u5E76\u8BA1\u5212\u8986\u76D6\u7684\u5168\u90E8 Teambition \u4EFB\u52A1 ID \u5217\u8868\uFF08\u82E5\u4E0E\u591A\u6761\u4EFB\u52A1\u903B\u8F91\u4EA4\u53C9\u5E76\u5408\u5E76\uFF0C\u52A1\u5FC5\u4F20\u5165\u5168\u90E8\u5173\u8054 taskId\uFF09"),
        relatedTasks: z.array(
          z.object({
            taskId: z.string().min(1),
            uniqueId: z.number().optional(),
            title: z.string().min(1),
            taskUrl: z.string().min(1),
            tbStatusId: z.string().optional(),
            tbStatusName: z.string().optional(),
            priority: z.string().optional(),
            executor: z.string().optional()
          })
        ).optional().describe("\u5408\u5E76\u8BA1\u5212\u5173\u8054\u7684\u5404\u4EFB\u52A1\u6458\u8981\u5217\u8868\uFF08\u7528\u4E8E\u9762\u677F\u5C55\u793A\u4E0E\u4E00\u952E\u591A\u4EFB\u52A1\u6539\u72B6\u6001\uFF09"),
        projectId: z.string().default("").describe("Teambition \u9879\u76EE ID"),
        projectName: z.string().default("").describe("Teambition \u9879\u76EE\u540D\u79F0"),
        title: z.string().min(1).describe("\u4EFB\u52A1\u6807\u9898"),
        tbStatusId: z.string().default("").describe("Teambition \u5DE5\u4F5C\u6D41\u72B6\u6001 ID"),
        tbStatusName: z.string().default("").describe("Teambition \u5DE5\u4F5C\u6D41\u72B6\u6001\u540D\u79F0"),
        priority: z.string().default("\u666E\u901A").describe("\u4F18\u5148\u7EA7\u663E\u793A\u6587\u672C"),
        executor: z.string().default("\u672A\u6307\u6D3E").describe("\u6267\u884C\u4EBA\u59D3\u540D"),
        planStatus: z.enum(["draft", "pending_review", "approved", "in_progress", "pending_acceptance", "rejected"]).optional().describe("\u8BA1\u5212\u72B6\u6001\uFF0C\u9ED8\u8BA4 pending_review"),
        scope: z.enum(["single", "dual"]).optional().describe("\u9700\u6C42\u8303\u56F4\uFF1Asingle\uFF08\u5355\u9879\u76EE\uFF09\u6216 dual\uFF08\u53CC\u7AEF\u9700\u6C42\uFF0C\u4EC5\u5728\u5F53\u524D\u9879\u76EE\u751F\u6210\u4E00\u4EFD\u8BA1\u5212\uFF0C\u6267\u884C\u65F6\u8054\u52A8\u53CC\u7AEF\uFF09"),
        companionProjectPath: z.string().optional().describe("\u53CC\u7AEF\u9700\u6C42\u65F6\u5173\u8054\u7684\u53E6\u4E00\u7AEF\u9879\u76EE\u8DEF\u5F84\uFF08\u4EC5\u4F5C\u8C03\u7814\u4E0E\u6267\u884C\u53C2\u8003\uFF0C\u4E0D\u5728\u8BE5\u76EE\u5F55\u751F\u6210\u8BA1\u5212\uFF09"),
        autoExecute: z.boolean().optional().describe("\u662F\u5426\u5141\u8BB8 AI \u7EC6\u5316\u540E\u8DF3\u8FC7\u5BA1\u67E5\u76F4\u63A5\u6267\u884C\uFF08\u9ED8\u8BA4 false\uFF09"),
        bodyMarkdown: z.string().min(1).describe("\u8BA1\u5212\u6B63\u6587 Markdown \u5185\u5BB9\uFF08\u4E0D\u542B Frontmatter\uFF09")
      },
      _meta: {
        ui: { visibility: ["model", "app"] }
      }
    },
    async (input) => {
      try {
        const saved = planStore.savePlan(input);
        const supersededNote = saved.supersededFiles && saved.supersededFiles.length > 0 ? `\uFF08\u5E76\u5DF2\u81EA\u52A8\u6E05\u7406\u88AB\u5408\u5E76\u7684\u8349\u7A3F\uFF1A${saved.supersededFiles.join("\u3001")}\uFF09` : "";
        return okResult(`\u5DF2\u4FDD\u5B58\u8BA1\u5212\u6587\u4EF6\uFF1A${saved.filePath}${supersededNote}`, {
          plan: saved,
          supersededFiles: saved.supersededFiles || []
        });
      } catch (err) {
        return errorResult(err);
      }
    }
  );
  registerAppTool(
    server,
    "set_project_plan_status",
    {
      title: "\u66F4\u65B0\u672C\u5730\u8BA1\u5212\u72B6\u6001",
      description: "\u7CBE\u786E\u66F4\u65B0\u6307\u5B9A\u8BA1\u5212\u6587\u4EF6\u7684 planStatus\uFF08\u4FDD\u7559\u4EBA\u5DE5\u7F16\u8F91\u7684\u6B63\u6587\uFF09\uFF0C\u53EF\u9009\u8FFD\u52A0\u6267\u884C\u8BB0\u5F55\u4E0E\u53D8\u66F4\u6458\u8981\u3002",
      inputSchema: {
        projectPath: z.string().min(1).describe("\u672C\u5730\u9879\u76EE\u6839\u76EE\u5F55\u7EDD\u5BF9\u8DEF\u5F84"),
        taskId: z.string().min(1).describe("Teambition \u4EFB\u52A1 ID"),
        planStatus: z.enum(["draft", "pending_review", "approved", "in_progress", "pending_acceptance", "rejected"]).describe("\u76EE\u6807\u8BA1\u5212\u72B6\u6001"),
        executionSummary: z.string().optional().describe("\u53EF\u9009\u7684\u6267\u884C\u8BB0\u5F55\u4E0E\u9A8C\u8BC1\u7ED3\u8BBA\u6458\u8981")
      },
      _meta: {
        ui: { visibility: ["model", "app"] }
      }
    },
    async ({ projectPath, taskId, planStatus, executionSummary }) => {
      try {
        const updated = planStore.setPlanStatus(
          projectPath,
          taskId,
          planStatus,
          executionSummary
        );
        return okResult(`\u5DF2\u5C06\u4EFB\u52A1 ${taskId} \u7684\u8BA1\u5212\u72B6\u6001\u66F4\u65B0\u4E3A ${planStatus}\u3002`, { plan: updated });
      } catch (err) {
        return errorResult(err);
      }
    }
  );
  registerAppTool(
    server,
    "app_get_settings",
    {
      title: "\u8BFB\u53D6\u63D2\u4EF6\u914D\u7F6E",
      description: "\u83B7\u53D6\u8131\u654F\u540E\u7684\u63D2\u4EF6\u914D\u7F6E\uFF08Token \u4EC5\u8FD4\u56DE\u9884\u89C8\uFF09\u3001\u672C\u5730\u9879\u76EE\u5217\u8868\u4E0E\u9879\u76EE\u6620\u5C04\u3002",
      inputSchema: {},
      _meta: { ui: { visibility: ["app"] } }
    },
    async () => {
      try {
        const settings = configStore.getMaskedSettings();
        return okResult("\u8BFB\u53D6\u8BBE\u7F6E\u6210\u529F", { settings });
      } catch (err) {
        return errorResult(err);
      }
    }
  );
  registerAppTool(
    server,
    "app_save_settings",
    {
      title: "\u4FDD\u5B58\u63D2\u4EF6\u914D\u7F6E",
      description: "\u4FDD\u5B58\u4E2A\u4EBA User Token\u3001\u672C\u5730\u9879\u76EE\u5217\u8868\u3001\u9879\u76EE\u6620\u5C04\u4E0E\u5206\u9875\u5927\u5C0F\u3002",
      inputSchema: {
        teambitionToken: z.string().optional().describe("\u7559\u7A7A\u8868\u793A\u4FDD\u6301\u539F\u6709 Token \u4E0D\u53D8"),
        teambitionEndpoint: z.string().optional(),
        localProjects: z.array(
          z.object({
            id: z.string(),
            name: z.string(),
            path: z.string()
          })
        ).optional(),
        projectBindings: z.record(z.string(), z.string()).optional(),
        defaultPageSize: z.number().int().min(1).max(50).optional(),
        defaultStatusNames: z.array(z.string()).optional()
      },
      _meta: { ui: { visibility: ["app"] } }
    },
    async (args) => {
      try {
        const settings = configStore.saveSettings(args);
        return okResult("\u63D2\u4EF6\u8BBE\u7F6E\u5DF2\u4FDD\u5B58", { settings });
      } catch (err) {
        return errorResult(err);
      }
    }
  );
  registerAppTool(
    server,
    "app_test_connection",
    {
      title: "\u6D4B\u8BD5 Teambition \u8FDE\u63A5",
      description: "\u6821\u9A8C\u5F53\u524D\u914D\u7F6E\u7684 Teambition User Token \u8FDE\u901A\u6027\u53CA\u8FDC\u7AEF\u5DE5\u5177\u6570\u91CF\u3002",
      inputSchema: {
        teambitionToken: z.string().optional().describe("\u82E5\u4F20\u5165\u5219\u4F7F\u7528\u8BE5\u4E34\u65F6 Token \u6D4B\u8BD5\uFF0C\u5426\u5219\u4F7F\u7528\u5DF2\u4FDD\u5B58 Token"),
        teambitionEndpoint: z.string().optional()
      },
      _meta: { ui: { visibility: ["app"] } }
    },
    async (args) => {
      try {
        const cfg = configStore.getConfig();
        const token = args.teambitionToken?.trim() || cfg.teambitionToken;
        const endpoint = args.teambitionEndpoint?.trim() || cfg.teambitionEndpoint;
        const result = await tbBridge.testConnection(endpoint, token);
        return okResult(result.ok ? "\u8FDE\u63A5\u6210\u529F" : `\u8FDE\u63A5\u5931\u8D25: ${result.error}`, { connection: result });
      } catch (err) {
        return errorResult(err);
      }
    }
  );
  registerAppTool(
    server,
    "app_list_tb_projects",
    {
      title: "\u67E5\u8BE2 Teambition \u9879\u76EE\u5217\u8868",
      description: "\u6309\u5173\u952E\u8BCD\u6216\u6211\u53C2\u4E0E\u7684\u9879\u76EE\u67E5\u8BE2 Teambition \u9879\u76EE\u5217\u8868\u3002",
      inputSchema: {
        keyword: z.string().optional(),
        myOnly: z.boolean().optional(),
        pageSize: z.number().int().min(1).max(100).optional(),
        pageToken: z.string().optional()
      },
      _meta: { ui: { visibility: ["app"] } }
    },
    async (args) => {
      try {
        const cfg = configStore.getConfig();
        const data = await tbBridge.listProjects(cfg.teambitionEndpoint, cfg.teambitionToken, args);
        return okResult(`\u83B7\u53D6\u5230 ${data.projects.length} \u4E2A\u9879\u76EE`, data);
      } catch (err) {
        return errorResult(err);
      }
    }
  );
  registerAppTool(
    server,
    "app_list_tb_statuses",
    {
      title: "\u67E5\u8BE2 Teambition \u9879\u76EE\u5DE5\u4F5C\u6D41\u72B6\u6001",
      description: "\u83B7\u53D6\u6307\u5B9A Teambition \u9879\u76EE\u7684\u6240\u6709\u6709\u6548\u5DE5\u4F5C\u6D41\u72B6\u6001\u5217\u8868\u3002",
      inputSchema: {
        projectId: z.string().min(1)
      },
      _meta: { ui: { visibility: ["app"] } }
    },
    async ({ projectId }) => {
      try {
        const cfg = configStore.getConfig();
        const statuses = await tbBridge.listProjectStatuses(
          cfg.teambitionEndpoint,
          cfg.teambitionToken,
          projectId
        );
        return okResult(`\u83B7\u53D6\u5230 ${statuses.length} \u4E2A\u5DE5\u4F5C\u6D41\u72B6\u6001`, { statuses });
      } catch (err) {
        return errorResult(err);
      }
    }
  );
  registerAppTool(
    server,
    "app_query_tb_tasks",
    {
      title: "\u7B5B\u9009 Teambition \u9879\u76EE\u4EFB\u52A1",
      description: "\u6309\u9879\u76EE\u3001\u5DE5\u4F5C\u6D41\u72B6\u6001\u3001\u5173\u952E\u8BCD\u3001\u6307\u6D3E\u4EBA\u53CA\u5206\u9875\u7B5B\u9009\u4EFB\u52A1\uFF0C\u5E76\u6807\u6CE8\u672C\u5730\u662F\u5426\u5DF2\u5B58\u5728\u8BA1\u5212\u3002",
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
        pageSize: z.number().int().min(1).max(50).optional()
      },
      _meta: { ui: { visibility: ["app"] } }
    },
    async (args) => {
      try {
        const cfg = configStore.getConfig();
        let existingPlanMap = /* @__PURE__ */ new Map();
        if (args.localProjectPath?.trim()) {
          try {
            const localRes = planStore.listPlans(args.localProjectPath);
            existingPlanMap = /* @__PURE__ */ new Map();
            for (const p of localRes.plans) {
              const ids = p.taskIds && p.taskIds.length > 0 ? p.taskIds : [p.taskId];
              for (const tid of ids) {
                existingPlanMap.set(tid, { status: p.planStatus, filePath: p.filePath });
              }
            }
          } catch {
            existingPlanMap = /* @__PURE__ */ new Map();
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
          pageSize: args.pageSize ?? cfg.defaultPageSize
        });
        const enrichedTasks = queryRes.tasks.map((t) => {
          const hit = existingPlanMap.get(t.id);
          return {
            ...t,
            hasLocalPlan: Boolean(hit),
            localPlanStatus: hit?.status,
            localPlanPath: hit?.filePath
          };
        });
        return okResult(`\u5339\u914D\u5230 ${queryRes.totalMatched} \u6761\u4EFB\u52A1\uFF0C\u5F53\u524D\u7B2C ${queryRes.page} \u9875`, {
          ...queryRes,
          tasks: enrichedTasks
        });
      } catch (err) {
        return errorResult(err);
      }
    }
  );
  registerAppTool(
    server,
    "app_list_local_plans",
    {
      title: "\u9762\u677F\u8BFB\u53D6\u672C\u5730\u8BA1\u5212\u5217\u8868",
      description: "\u8BFB\u53D6\u6307\u5B9A\u672C\u5730\u9879\u76EE teambitionPlan/ \u76EE\u5F55\u4E0B\u7684\u5168\u90E8\u8BA1\u5212\uFF0C\u5E76\u9644\u5E26 .gitignore \u5FFD\u7565\u68C0\u67E5\u7ED3\u679C\u3002",
      inputSchema: {
        projectPath: z.string().min(1)
      },
      _meta: { ui: { visibility: ["app"] } }
    },
    async ({ projectPath }) => {
      try {
        if (!isExistingDir2(projectPath)) {
          const resolved = projectPath.trim() ? path3.resolve(projectPath.trim()) : "";
          return okResult("\u76EE\u6807\u672C\u5730\u9879\u76EE\u76EE\u5F55\u5DF2\u4E0D\u5B58\u5728\uFF08\u53EF\u80FD\u5DF2\u5220\u9664\u5206\u652F/\u5DE5\u4F5C\u6811\uFF09", {
            projectPath: resolved,
            planDir: resolved ? path3.join(resolved, PLAN_DIR_NAME) : "",
            plans: [],
            existingTaskIds: [],
            hasGitignoreRule: true,
            directoryExists: false
          });
        }
        const res = planStore.listPlans(projectPath);
        const gitignore = planStore.ensurePlanGitignore(projectPath, false);
        return okResult(`\u5171 ${res.plans.length} \u4EFD\u8BA1\u5212`, {
          ...res,
          hasGitignoreRule: gitignore.hasIgnoreRule,
          directoryExists: true
        });
      } catch (err) {
        return errorResult(err);
      }
    }
  );
  registerAppTool(
    server,
    "app_read_local_plan",
    {
      title: "\u8BFB\u53D6\u672C\u5730\u8BA1\u5212\u6B63\u6587",
      description: "\u8BFB\u53D6\u6307\u5B9A\u672C\u5730\u9879\u76EE\u67D0\u6761\u4EFB\u52A1\u7684\u8BA1\u5212\u6587\u4EF6\u5168\u6587\u7528\u4E8E\u5185\u5D4C\u9884\u89C8\u3002",
      inputSchema: {
        projectPath: z.string().min(1),
        taskId: z.string().min(1)
      },
      _meta: { ui: { visibility: ["app"] } }
    },
    async ({ projectPath, taskId }) => {
      try {
        const res = planStore.readPlan(projectPath, taskId);
        return okResult(`\u8BFB\u53D6\u8BA1\u5212 ${res.plan.fileName} \u6210\u529F`, res);
      } catch (err) {
        return errorResult(err);
      }
    }
  );
  registerAppTool(
    server,
    "app_delete_local_plan",
    {
      title: "\u5220\u9664\u672C\u5730\u8BA1\u5212\u6587\u4EF6",
      description: "\u5B89\u5168\u5220\u9664\u6307\u5B9A\u672C\u5730\u9879\u76EE teambitionPlan/ \u76EE\u5F55\u4E0B\u7684\u5BF9\u5E94\u4EFB\u52A1\u8BA1\u5212\u6587\u4EF6\u3002",
      inputSchema: {
        projectPath: z.string().min(1),
        taskId: z.string().min(1)
      },
      _meta: { ui: { visibility: ["app"] } }
    },
    async ({ projectPath, taskId }) => {
      try {
        if (!isExistingDir2(projectPath)) {
          return okResult("\u672C\u5730\u76EE\u5F55\u5DF2\u4E0D\u5B58\u5728\uFF0C\u65E0\u9700\u5220\u9664", {
            deleted: false,
            alreadyMissing: true,
            filePath: "",
            fileName: ""
          });
        }
        try {
          const res = planStore.deletePlan(projectPath, taskId);
          return okResult(`\u5DF2\u79FB\u9664\u8BA1\u5212\u6587\u4EF6 ${res.fileName}`, res);
        } catch (delErr) {
          const msg = delErr instanceof Error ? delErr.message : String(delErr);
          if (msg.includes("\u672A\u627E\u5230\u4EFB\u52A1") || msg.includes("\u4E0D\u5B58\u5728")) {
            return okResult("\u672C\u5730\u8BA1\u5212\u6587\u4EF6\u5DF2\u4E0D\u5B58\u5728\uFF0C\u65E0\u9700\u5220\u9664", {
              deleted: false,
              alreadyMissing: true,
              filePath: "",
              fileName: ""
            });
          }
          throw delErr;
        }
      } catch (err) {
        return errorResult(err);
      }
    }
  );
  registerAppTool(
    server,
    "app_get_available_statuses",
    {
      title: "\u83B7\u53D6\u4EFB\u52A1\u53EF\u6D41\u8F6C\u72B6\u6001",
      description: "\u67E5\u8BE2\u4EFB\u52A1\u5F53\u524D\u72B6\u6001\u4E0E Teambition \u5141\u8BB8\u6D41\u8F6C\u5230\u7684\u5168\u90E8\u76EE\u6807\u5DE5\u4F5C\u6D41\u72B6\u6001\u3002",
      inputSchema: {
        taskId: z.string().min(1),
        projectId: z.string().optional()
      },
      _meta: { ui: { visibility: ["app"] } }
    },
    async ({ taskId, projectId }) => {
      try {
        const cfg = configStore.getConfig();
        const data = await tbBridge.getAvailableTaskStatuses(
          cfg.teambitionEndpoint,
          cfg.teambitionToken,
          taskId,
          projectId
        );
        return okResult(`\u83B7\u53D6\u5230 ${data.availableStatuses.length} \u4E2A\u53EF\u9009\u72B6\u6001`, data);
      } catch (err) {
        return errorResult(err);
      }
    }
  );
  registerAppTool(
    server,
    "app_update_tb_task_status",
    {
      title: "\u4FEE\u6539\u4EFB\u52A1\u72B6\u6001\u5E76\u6309\u9700\u6E05\u7406\u8BA1\u5212",
      description: "\u8C03\u7528 Teambition \u4FEE\u6539\u4EFB\u52A1\u5DE5\u4F5C\u6D41\u72B6\u6001\u5E76\u56DE\u67E5\u6821\u9A8C\u8FDC\u7AEF\u751F\u6548\uFF1B\u4EC5\u5728\u6821\u9A8C\u6210\u529F\u540E\u6309\u9009\u9879\u79FB\u9664\u672C\u5730\u8BA1\u5212\u6587\u4EF6\u3002",
      inputSchema: {
        projectPath: z.string().optional().describe("\u672C\u5730\u9879\u76EE\u6839\u76EE\u5F55\u7EDD\u5BF9\u8DEF\u5F84\uFF08\u53EF\u9009\uFF1B\u5206\u652F\u76EE\u5F55\u5DF2\u5220\u9664\u65F6\u4ECD\u53EF\u4FEE\u6539\u8FDC\u7AEF\u72B6\u6001\uFF09"),
        taskId: z.string().min(1),
        taskIds: z.array(z.string().min(1)).optional().describe("\u5408\u5E76\u8BA1\u5212\u9700\u540C\u6B65\u4FEE\u6539\u7684\u5168\u90E8 Teambition \u4EFB\u52A1 ID \u5217\u8868\uFF08\u4E0D\u4F20\u5219\u4EC5\u66F4\u65B0 taskId\uFF09"),
        targetStatusId: z.string().min(1),
        updateNote: z.string().optional(),
        addComment: z.string().optional(),
        removeLocalPlan: z.boolean().default(true)
      },
      _meta: { ui: { visibility: ["app"] } }
    },
    async (args) => {
      try {
        const cfg = configStore.getConfig();
        const targetIds = Array.from(
          new Set((args.taskIds && args.taskIds.length > 0 ? args.taskIds : [args.taskId]).map((id) => id.trim()).filter(Boolean))
        );
        const updatedTasks = [];
        const failedTasks = [];
        const commentErrors = [];
        let commentPostedAny = false;
        for (const tid of targetIds) {
          try {
            const updateRes = await tbBridge.updateTaskStatus(
              cfg.teambitionEndpoint,
              cfg.teambitionToken,
              {
                taskId: tid,
                targetStatusId: args.targetStatusId,
                updateNote: args.updateNote,
                addComment: args.addComment
              }
            );
            updatedTasks.push(updateRes.updatedTask);
            if (updateRes.commentPosted) commentPostedAny = true;
            if (updateRes.commentError) commentErrors.push(`${tid}: ${updateRes.commentError}`);
          } catch (err) {
            failedTasks.push({
              taskId: tid,
              error: err instanceof Error ? err.message : String(err)
            });
          }
        }
        if (updatedTasks.length === 0 && failedTasks.length > 0) {
          throw new Error(failedTasks.map((f) => `${f.taskId}: ${f.error}`).join("\uFF1B"));
        }
        let removedPlan = null;
        let localPlanAlreadyMissing = false;
        let removePlanError;
        if (args.removeLocalPlan && failedTasks.length === 0) {
          const cleanProjectPath = args.projectPath?.trim() || "";
          if (!cleanProjectPath || !isExistingDir2(cleanProjectPath)) {
            localPlanAlreadyMissing = true;
          } else {
            try {
              removedPlan = planStore.deletePlan(cleanProjectPath, args.taskId);
            } catch (delErr) {
              const msg = delErr instanceof Error ? delErr.message : String(delErr);
              if (msg.includes("\u672A\u627E\u5230\u4EFB\u52A1") || msg.includes("\u4E0D\u5B58\u5728")) {
                localPlanAlreadyMissing = true;
              } else {
                removePlanError = msg;
              }
            }
          }
        }
        const primaryUpdated = updatedTasks[0] || null;
        const statusText = primaryUpdated?.tfsName || args.targetStatusId;
        return okResult(
          `\u5DF2\u66F4\u65B0 ${updatedTasks.length}/${targetIds.length} \u6761\u4EFB\u52A1\u72B6\u6001\u4E3A\u300C${statusText}\u300D${removedPlan ? `\uFF0C\u5E76\u5DF2\u79FB\u9664\u672C\u5730\u8BA1\u5212 ${removedPlan.fileName}` : ""}\u3002`,
          {
            updatedTask: primaryUpdated,
            updatedTasks,
            failedTasks,
            commentPosted: commentPostedAny,
            commentError: commentErrors.length > 0 ? commentErrors.join("\uFF1B") : void 0,
            removedPlan,
            localPlanAlreadyMissing,
            removePlanError
          }
        );
      } catch (err) {
        return errorResult(err);
      }
    }
  );
  registerAppTool(
    server,
    "app_ensure_plan_gitignore",
    {
      title: "\u914D\u7F6E\u76EE\u6807\u9879\u76EE gitignore",
      description: "\u68C0\u67E5\u5E76\u5728\u6307\u5B9A\u672C\u5730\u9879\u76EE .gitignore \u4E2D\u8FFD\u52A0 /teambitionPlan/ \u5FFD\u7565\u89C4\u5219\u3002",
      inputSchema: {
        projectPath: z.string().min(1),
        write: z.boolean().default(true)
      },
      _meta: { ui: { visibility: ["app"] } }
    },
    async ({ projectPath, write }) => {
      try {
        const res = planStore.ensurePlanGitignore(projectPath, write);
        return okResult(
          res.updated ? `\u5DF2\u5411 ${res.gitignorePath} \u8FFD\u52A0 /${PLAN_DIR_NAME}/` : "\u5FFD\u7565\u89C4\u5219\u72B6\u6001\u68C0\u67E5\u5B8C\u6210",
          res
        );
      } catch (err) {
        return errorResult(err);
      }
    }
  );
  registerAppTool(
    server,
    "app_get_task_full_detail",
    {
      title: "\u9762\u677F\u67E5\u770B\u4EFB\u52A1\u5B8C\u6574\u8BE6\u60C5",
      description: "\u83B7\u53D6\u6307\u5B9A Teambition \u4EFB\u52A1\u7684\u5B8C\u6574\u8BE6\u60C5\u4E0E\u5B50\u4EFB\u52A1\u5217\u8868\u3002",
      inputSchema: {
        taskId: z.string().min(1)
      },
      _meta: { ui: { visibility: ["app"] } }
    },
    async ({ taskId }) => {
      try {
        const cfg = configStore.getConfig();
        const detail = await tbBridge.getTaskFullDetail(
          cfg.teambitionEndpoint,
          cfg.teambitionToken,
          taskId
        );
        return okResult(`\u83B7\u53D6\u4EFB\u52A1 ${taskId} \u8BE6\u60C5\u6210\u529F`, detail);
      } catch (err) {
        return errorResult(err);
      }
    }
  );
  registerAppTool(
    server,
    "app_batch_update_tb_task_status",
    {
      title: "\u6279\u91CF\u4FEE\u6539\u4EFB\u52A1\u5DE5\u4F5C\u6D41\u72B6\u6001",
      description: "\u6279\u91CF\u66F4\u65B0\u591A\u6761 Teambition \u4EFB\u52A1\u7684\u5DE5\u4F5C\u6D41\u72B6\u6001\u5E76\u56DE\u67E5\u6821\u9A8C\uFF0C\u6309\u9700\u6E05\u7406\u5BF9\u5E94\u672C\u5730\u8BA1\u5212\u3002",
      inputSchema: {
        taskIds: z.array(z.string().min(1)).min(1),
        targetStatusId: z.string().min(1),
        updateNote: z.string().optional(),
        localProjectPath: z.string().optional(),
        removeLocalPlan: z.boolean().default(false)
      },
      _meta: { ui: { visibility: ["app"] } }
    },
    async (args) => {
      try {
        const cfg = configStore.getConfig();
        const batchRes = await tbBridge.batchUpdateTaskStatus(
          cfg.teambitionEndpoint,
          cfg.teambitionToken,
          {
            taskIds: args.taskIds,
            targetStatusId: args.targetStatusId,
            updateNote: args.updateNote
          }
        );
        const removedFiles = [];
        if (args.removeLocalPlan && args.localProjectPath?.trim()) {
          for (const taskId of batchRes.succeededIds) {
            try {
              const delRes = planStore.deletePlan(args.localProjectPath, taskId);
              removedFiles.push(delRes.fileName);
            } catch {
            }
          }
        }
        return okResult(
          `\u6279\u91CF\u66F4\u65B0\u5B8C\u6210\uFF1A\u6210\u529F ${batchRes.succeededIds.length} \u6761\uFF0C\u5931\u8D25 ${batchRes.failedItems.length} \u6761\u3002`,
          {
            ...batchRes,
            removedFiles
          }
        );
      } catch (err) {
        return errorResult(err);
      }
    }
  );
  registerAppTool(
    server,
    "app_fetch_image_data_url",
    {
      title: "\u5B89\u5168\u4EE3\u7406\u52A0\u8F7D Teambition \u56FE\u7247",
      description: "\u4E0B\u8F7D Teambition/OSS \u7B7E\u540D\u56FE\u7247\u5E76\u8F6C\u4E3A Base64 Data URL \u4F9B\u9762\u677F\u5185\u5D4C\u9884\u89C8\u3002",
      inputSchema: {
        url: z.string().url().describe("\u5E26\u7B7E\u540D\u7684\u56FE\u7247 HTTPS URL")
      },
      _meta: { ui: { visibility: ["app"] } }
    },
    async ({ url }) => {
      try {
        const res = await tbBridge.fetchImageAsDataUrl(url);
        return okResult(`\u56FE\u7247\u52A0\u8F7D\u6210\u529F (${res.byteLength} \u5B57\u8282)`, res);
      } catch (err) {
        return errorResult(err);
      }
    }
  );
  registerAppTool(
    server,
    "app_create_plan_drafts",
    {
      title: "\u76F4\u63A5\u843D\u76D8 Teambition \u8BA1\u5212\u8349\u7A3F",
      description: "\u81EA\u52A8\u62C9\u53D6\u6307\u5B9A\u4EFB\u52A1\u7684\u5B8C\u6574\u8BE6\u60C5\uFF08\u542B\u56FE\u7247\u3001\u9644\u4EF6\u3001\u8BC4\u8BBA\u3001\u5B50\u4EFB\u52A1\uFF09\u5E76\u76F4\u63A5\u5199\u5165\u76EE\u6807\u9879\u76EE teambitionPlan/ \u76EE\u5F55\uFF0C\u7B49\u5F85 AI \u7EC6\u5316\u3002",
      inputSchema: {
        projectPath: z.string().min(1).describe("\u76EE\u6807\u672C\u5730\u9879\u76EE\u6839\u76EE\u5F55\u7EDD\u5BF9\u8DEF\u5F84"),
        taskIds: z.array(z.string().min(1)).min(1).describe("\u9009\u4E2D\u7684 Teambition \u4EFB\u52A1 ID \u5217\u8868"),
        scope: z.enum(["single", "dual"]).default("single").describe("\u9700\u6C42\u8303\u56F4\uFF1Asingle \u6216 dual"),
        companionProjectPath: z.string().optional().describe("\u53CC\u7AEF\u9700\u6C42\u65F6\u5173\u8054\u7684\u53E6\u4E00\u7AEF\u53C2\u8003\u76EE\u5F55"),
        extraNote: z.string().optional().describe("\u7528\u6237\u5728\u751F\u6210\u524D\u8865\u5145\u7684\u8BF4\u660E\u5185\u5BB9"),
        groupingMode: z.enum(["auto", "merge", "separate"]).default("auto").describe("\u591A\u4EFB\u52A1\u7EC4\u7EC7\u7B56\u7565\uFF1Aauto\uFF08\u7531 AI \u5224\u65AD\u4EA4\u53C9\u5E76\u51B3\u5B9A\u5408\u5E76\u6216\u62C6\u5206\uFF09\u3001merge\uFF08\u7ACB\u5373\u5408\u5E76\u4E3A\u540C\u4E00\u4EFD\u8BA1\u5212\uFF09\u3001separate\uFF08\u5206\u522B\u72EC\u7ACB\u751F\u6210\uFF09"),
        mergedTitle: z.string().optional().describe("\u5F53 groupingMode=merge \u65F6\u7684\u81EA\u5B9A\u4E49\u8BA1\u5212\u6807\u9898\uFF08\u53EF\u9009\uFF09"),
        autoExecute: z.boolean().default(false).describe("\u662F\u5426\u5728 AI \u7EC6\u5316\u8BA1\u5212\u540E\u7ACB\u5373\u6267\u884C\uFF08\u8DF3\u8FC7\u4EBA\u5DE5\u5BA1\u67E5\uFF0C\u9ED8\u8BA4 false\uFF09")
      },
      _meta: { ui: { visibility: ["app"] } }
    },
    async (args) => {
      try {
        const cfg = configStore.getConfig();
        const createdPlans = [];
        const failedItems = [];
        const fetchedDetails = [];
        for (const taskId of args.taskIds) {
          try {
            const detail = await tbBridge.getTaskFullDetail(
              cfg.teambitionEndpoint,
              cfg.teambitionToken,
              taskId
            );
            fetchedDetails.push(detail);
          } catch (err) {
            failedItems.push({
              taskId,
              error: err instanceof Error ? err.message : String(err)
            });
          }
        }
        if (fetchedDetails.length > 1 && args.groupingMode === "merge") {
          const primary = fetchedDetails[0].task;
          const relatedTasks = fetchedDetails.map((d) => ({
            taskId: d.task.id,
            uniqueId: d.task.uniqueId,
            title: d.task.content,
            taskUrl: d.task.taskUrl,
            tbStatusId: d.task.tfsId,
            tbStatusName: d.task.tfsName || "",
            priority: d.task.priorityName || "\u666E\u901A",
            executor: d.task.executorName || "\u672A\u6307\u6D3E"
          }));
          const defaultMergedTitle = `\u8054\u5408\u8BA1\u5212(${fetchedDetails.length}\u9879)\uFF1A${fetchedDetails.slice(0, 2).map((d) => d.task.content).join(" + ")}${fetchedDetails.length > 2 ? " \u7B49" : ""}`;
          const mergedTitle = args.mergedTitle?.trim() || defaultMergedTitle;
          const bodyMarkdown = buildMergedPlanDraftMarkdown({
            mergedTitle,
            details: fetchedDetails,
            scope: args.scope,
            companionProjectPath: args.companionProjectPath?.trim() || "",
            extraNote: args.extraNote?.trim() || ""
          });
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
            priority: primary.priorityName || "\u666E\u901A",
            executor: primary.executorName || "\u672A\u6307\u6D3E",
            planStatus: "draft",
            scope: args.scope,
            companionProjectPath: args.companionProjectPath?.trim() || "",
            autoExecute: args.autoExecute,
            bodyMarkdown
          });
          createdPlans.push(saved);
        } else {
          for (const detail of fetchedDetails) {
            const bodyMarkdown = buildPlanDraftMarkdown({
              task: detail.task,
              subtasks: detail.subtasks,
              attachments: detail.attachments,
              comments: detail.comments,
              scope: args.scope,
              companionProjectPath: args.companionProjectPath?.trim() || "",
              extraNote: args.extraNote?.trim() || ""
            });
            const saved = planStore.savePlan({
              projectPath: args.projectPath,
              taskId: detail.task.id,
              projectId: detail.task.projectId,
              projectName: detail.task.projectName || "",
              title: detail.task.content,
              tbStatusId: detail.task.tfsId,
              tbStatusName: detail.task.tfsName || "",
              priority: detail.task.priorityName || "\u666E\u901A",
              executor: detail.task.executorName || "\u672A\u6307\u6D3E",
              planStatus: "draft",
              scope: args.scope,
              companionProjectPath: args.companionProjectPath?.trim() || "",
              autoExecute: args.autoExecute,
              bodyMarkdown
            });
            createdPlans.push(saved);
          }
        }
        const gitignore = planStore.ensurePlanGitignore(args.projectPath, false);
        return okResult(
          `\u5DF2\u5199\u5165 ${createdPlans.length} \u4EFD\u8BA1\u5212\u8349\u7A3F\u5230 ${args.projectPath}/${PLAN_DIR_NAME}/\uFF08\u5931\u8D25 ${failedItems.length} \u6761\uFF09\u3002`,
          {
            createdPlans,
            failedItems,
            hasGitignoreRule: gitignore.hasIgnoreRule,
            groupingMode: args.groupingMode
          }
        );
      } catch (err) {
        return errorResult(err);
      }
    }
  );
  registerAppTool(
    server,
    "app_copy_to_clipboard",
    {
      title: "\u5199\u5165\u7CFB\u7EDF\u526A\u8D34\u677F",
      description: "\u5C06\u53E3\u4EE4\u6216\u6587\u672C\u76F4\u63A5\u5199\u5165\u672C\u673A\u7CFB\u7EDF\u526A\u8D34\u677F\uFF0C\u7ED5\u5F00\u6C99\u76D2 iframe \u526A\u8D34\u677F\u9650\u5236\u3002",
      inputSchema: {
        text: z.string().min(1).describe("\u5F85\u5199\u5165\u526A\u8D34\u677F\u7684\u6587\u672C\u5185\u5BB9")
      },
      _meta: { ui: { visibility: ["app"] } }
    },
    async ({ text }) => {
      try {
        copyToSystemClipboard(text);
        return okResult("\u5DF2\u5199\u5165\u7CFB\u7EDF\u526A\u8D34\u677F", { copied: true });
      } catch (err) {
        return errorResult(err);
      }
    }
  );
  return server;
}
function copyToSystemClipboard(text) {
  if (process.platform === "darwin") {
    const res = spawnSync("pbcopy", [], { input: text, encoding: "utf8" });
    if (res.status === 0) return;
    throw new Error(res.stderr || "pbcopy \u6267\u884C\u5931\u8D25");
  }
  if (process.platform === "win32") {
    const res = spawnSync("clip", [], { input: text, encoding: "utf8" });
    if (res.status === 0) return;
    throw new Error(res.stderr || "clip \u6267\u884C\u5931\u8D25");
  }
  for (const [cmd, args] of [
    ["wl-copy", []],
    ["xclip", ["-selection", "clipboard"]],
    ["xsel", ["--clipboard", "--input"]]
  ]) {
    const res = spawnSync(cmd, [...args], { input: text, encoding: "utf8" });
    if (res.status === 0) return;
  }
  throw new Error("\u672A\u627E\u5230\u53EF\u7528\u7684\u7CFB\u7EDF\u526A\u8D34\u677F\u547D\u4EE4");
}
function formatScopeDesc(scope, companionProjectPath) {
  return scope === "dual" ? `\u53CC\u7AEF\u9700\u6C42\uFF08PC \u7AEF + \u624B\u673A\u7AEF\u8054\u52A8\uFF1B\u4EC5\u5728\u5F53\u524D\u9879\u76EE\u4FDD\u7559\u4E00\u4EFD\u8BA1\u5212\uFF0C\u6267\u884C\u65F6\u987B\u52A0\u8F7D \`change-application-for-multiple-projects\` \u6280\u80FD\u8054\u52A8\u4FEE\u6539\u4E24\u7AEF${companionProjectPath ? `\uFF1B\u5173\u8054\u53C2\u8003\u76EE\u5F55\uFF1A${companionProjectPath}` : ""}\uFF09` : "\u5355\u9879\u76EE\u9700\u6C42";
}
function buildPlanDraftMarkdown(params) {
  const { task, subtasks, attachments, comments, scope, companionProjectPath, extraNote } = params;
  const scopeDesc = formatScopeDesc(scope, companionProjectPath);
  const lines = [
    `# ${task.content}`,
    "",
    "## \u4EFB\u52A1\u539F\u6587\u4E0E\u80CC\u666F",
    `- **Teambition \u94FE\u63A5**\uFF1A${task.taskUrl}`,
    `- **\u6240\u5C5E\u9879\u76EE**\uFF1A${task.projectName || "\u672A\u77E5"} | **\u5F53\u524D\u72B6\u6001**\uFF1A${task.tfsName || "\u672A\u77E5"} | **\u7AEF**\uFF1A${task.platformName || "\u672A\u8BBE\u7F6E"} | **\u4F18\u5148\u7EA7**\uFF1A${task.priorityName || "\u666E\u901A"} | **\u6267\u884C\u4EBA**\uFF1A${task.executorName || "\u672A\u6307\u6D3E"}`,
    `- **\u751F\u6210\u8303\u56F4**\uFF1A${scopeDesc}`,
    `- **\u4EFB\u52A1\u63CF\u8FF0**\uFF1A`,
    task.note ? task.note : "\uFF08\u65E0\u6587\u5B57\u63CF\u8FF0\uFF09",
    "",
    "## \u8865\u5145\u9700\u6C42\u8BF4\u660E",
    extraNote || "\u65E0"
  ];
  if (attachments.length > 0) {
    lines.push("", "## \u4EFB\u52A1\u56FE\u7247\u4E0E\u9644\u4EF6");
    for (const att of attachments) {
      lines.push(`- [${att.kind}] ${att.name}\uFF08\u6765\u6E90\uFF1A${att.source}\uFF09\u2014 ${att.url}`);
    }
  }
  if (comments.length > 0) {
    lines.push("", "## \u4EFB\u52A1\u8BC4\u8BBA\u6458\u8981");
    for (const c of comments) {
      lines.push(`- **${c.author}**\uFF08${c.createdAt || "-"}\uFF09\uFF1A${c.content}`);
    }
  }
  if (subtasks.length > 0) {
    lines.push("", "## \u5B50\u4EFB\u52A1\u6E05\u5355");
    for (const s of subtasks) {
      lines.push(`- [ ] ${s.content}\uFF08${s.tfsName || (s.isDone ? "\u5DF2\u5B8C\u6210" : "\u672A\u5B8C\u6210")}\uFF09`);
    }
  }
  lines.push(
    "",
    "## \u4EE3\u7801\u5F71\u54CD\u8303\u56F4\uFF08\u5F85 AI \u7ED3\u5408\u4EE3\u7801\u5E93\u7EC6\u5316\uFF09",
    "- \u5F85\u5206\u6790",
    "",
    "## \u5B9E\u65BD\u6B65\u9AA4\uFF08\u5F85 AI \u7ED3\u5408\u4EE3\u7801\u5E93\u7EC6\u5316\uFF09",
    "1. \u5F85\u7ED3\u5408\u4EE3\u7801\u5E93\u8865\u5168\u5177\u4F53\u5B9E\u65BD\u65B9\u6848",
    "",
    "## \u98CE\u9669\u4E0E\u5F85\u786E\u8BA4\u4E8B\u9879",
    "- \u5F85\u786E\u8BA4",
    "",
    "## \u81EA\u6D4B\u4E0E\u4EBA\u5DE5\u9A8C\u6536\u6E05\u5355",
    "- [ ] \u7C7B\u578B\u68C0\u67E5\u4E0E\u76F8\u5173\u6A21\u5757\u6821\u9A8C\u901A\u8FC7",
    "- [ ] \u4EBA\u5DE5\u9A8C\u6536\u901A\u8FC7\u540E\u5728\u9762\u677F\u4FEE\u6539 Teambition \u4EFB\u52A1\u72B6\u6001"
  );
  return lines.join("\n");
}
function buildMergedPlanDraftMarkdown(params) {
  const { mergedTitle, details, scope, companionProjectPath, extraNote } = params;
  const scopeDesc = formatScopeDesc(scope, companionProjectPath);
  const lines = [
    `# ${mergedTitle}`,
    "",
    "## \u5305\u542B\u4EFB\u52A1\u6E05\u5355",
    `- **\u751F\u6210\u8303\u56F4**\uFF1A${scopeDesc}`,
    `- **\u5173\u8054\u4EFB\u52A1\u6570**\uFF1A${details.length} \u6761`,
    "",
    "| \u7F16\u53F7 | \u4EFB\u52A1\u6807\u9898 | \u7AEF | \u72B6\u6001 | \u4F18\u5148\u7EA7 | \u6267\u884C\u4EBA | Teambition \u94FE\u63A5 |",
    "| :--- | :--- | :--- | :--- | :--- | :--- | :--- |"
  ];
  for (const d of details) {
    const t = d.task;
    const num = t.uniqueId ? `#${t.uniqueId}` : t.id.slice(0, 8);
    const safeContent = t.content.replace(/\|/g, "\\|");
    lines.push(
      `| ${num} | ${safeContent} | ${t.platformName || "\u672A\u8BBE\u7F6E"} | ${t.tfsName || "\u672A\u77E5"} | ${t.priorityName || "\u666E\u901A"} | ${t.executorName || "\u672A\u6307\u6D3E"} | ${t.taskUrl} |`
    );
  }
  lines.push("", "## \u8865\u5145\u9700\u6C42\u8BF4\u660E", extraNote || "\u65E0");
  for (let i = 0; i < details.length; i += 1) {
    const { task, subtasks, attachments, comments } = details[i];
    const numPrefix = task.uniqueId ? `#${task.uniqueId} ` : "";
    lines.push(
      "",
      `## \u4EFB\u52A1 ${i + 1}\uFF1A${numPrefix}${task.content}`,
      `- **Teambition ID**\uFF1A\`${task.id}\` | **\u94FE\u63A5**\uFF1A${task.taskUrl}`,
      `- **\u6240\u5C5E\u9879\u76EE**\uFF1A${task.projectName || "\u672A\u77E5"} | **\u5F53\u524D\u72B6\u6001**\uFF1A${task.tfsName || "\u672A\u77E5"} | **\u7AEF**\uFF1A${task.platformName || "\u672A\u8BBE\u7F6E"} | **\u4F18\u5148\u7EA7**\uFF1A${task.priorityName || "\u666E\u901A"} | **\u6267\u884C\u4EBA**\uFF1A${task.executorName || "\u672A\u6307\u6D3E"}`,
      "- **\u4EFB\u52A1\u63CF\u8FF0**\uFF1A",
      task.note ? task.note : "\uFF08\u65E0\u6587\u5B57\u63CF\u8FF0\uFF09"
    );
    if (attachments.length > 0) {
      lines.push("- **\u56FE\u7247\u4E0E\u9644\u4EF6**\uFF1A");
      for (const att of attachments) {
        lines.push(`  - [${att.kind}] ${att.name}\uFF08\u6765\u6E90\uFF1A${att.source}\uFF09\u2014 ${att.url}`);
      }
    }
    if (comments.length > 0) {
      lines.push("- **\u8BC4\u8BBA\u6458\u8981**\uFF1A");
      for (const c of comments) {
        lines.push(`  - **${c.author}**\uFF08${c.createdAt || "-"}\uFF09\uFF1A${c.content}`);
      }
    }
    if (subtasks.length > 0) {
      lines.push("- **\u5B50\u4EFB\u52A1\u6E05\u5355**\uFF1A");
      for (const s of subtasks) {
        lines.push(`  - [ ] ${s.content}\uFF08${s.tfsName || (s.isDone ? "\u5DF2\u5B8C\u6210" : "\u672A\u5B8C\u6210")}\uFF09`);
      }
    }
  }
  lines.push(
    "",
    "## \u903B\u8F91\u4EA4\u53C9\u70B9\u4E0E\u8054\u52A8\u5206\u6790\uFF08\u5F85 AI \u7ED3\u5408\u4EE3\u7801\u5E93\u7EC6\u5316\uFF09",
    "- \u5F85\u5206\u6790\u4E0A\u8FF0\u4EFB\u52A1\u5171\u540C\u6D89\u53CA\u7684\u7EC4\u4EF6\u3001\u72B6\u6001\u6D41\u3001\u63A5\u53E3\u4E0E\u8FB9\u754C\u4F9D\u8D56",
    "",
    "## \u4EE3\u7801\u5F71\u54CD\u8303\u56F4\uFF08\u5F85 AI \u7ED3\u5408\u4EE3\u7801\u5E93\u7EC6\u5316\uFF09",
    "- \u5F85\u5206\u6790",
    "",
    "## \u5B9E\u65BD\u6B65\u9AA4\uFF08\u5F85 AI \u7ED3\u5408\u4EE3\u7801\u5E93\u7EC6\u5316\uFF09",
    "1. \u5F85\u7ED3\u5408\u4EE3\u7801\u5E93\u8865\u5168\u7EDF\u7B79\u5B9E\u65BD\u65B9\u6848",
    "",
    "## \u98CE\u9669\u4E0E\u5F85\u786E\u8BA4\u4E8B\u9879",
    "- \u5F85\u786E\u8BA4",
    "",
    "## \u81EA\u6D4B\u4E0E\u4EBA\u5DE5\u9A8C\u6536\u6E05\u5355",
    "- [ ] \u7C7B\u578B\u68C0\u67E5\u4E0E\u76F8\u5173\u6A21\u5757\u6821\u9A8C\u901A\u8FC7"
  );
  for (const d of details) {
    lines.push(`- [ ] \u4EFB\u52A1\u300C${d.task.content}\u300D\u9700\u6C42\u70B9\u9A8C\u6536\u901A\u8FC7`);
  }
  lines.push("- [ ] \u4EBA\u5DE5\u9A8C\u6536\u901A\u8FC7\u540E\u5728\u9762\u677F\u4E00\u6B21\u6027\u66F4\u65B0\u5168\u90E8\u5173\u8054 Teambition \u4EFB\u52A1\u72B6\u6001");
  return lines.join("\n");
}
async function main() {
  const server = createServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("[teambition-plan-hub] MCP App Server \u5DF2\u5C31\u7EEA (stdio)");
}
main().catch((err) => {
  console.error("[teambition-plan-hub] \u670D\u52A1\u542F\u52A8\u5F02\u5E38:", err);
  process.exit(1);
});
