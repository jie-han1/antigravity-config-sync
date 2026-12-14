import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import type { LocalProjectItem, MaskedPluginSettings, PluginConfig } from "./types.js"

const DEFAULT_ENDPOINT = "https://open.teambition.com/api/mcp/v2"
const DEFAULT_PAGE_SIZE = 10

/**
 * 判断本地目录路径是否存在且为文件夹
 * @param dirPath - 本地目录绝对路径
 * @returns 是否存在且为有效文件夹
 */
function isExistingDir(dirPath: string): boolean {
  try {
    const trimmed = dirPath.trim()
    return Boolean(trimmed) && fs.existsSync(trimmed) && fs.statSync(trimmed).isDirectory()
  } catch {
    return false
  }
}

/**
 * 解析当前插件根目录
 * @returns 插件根目录绝对路径
 */
export function getPluginRoot(): string {
  const currentFile = fileURLToPath(import.meta.url)
  const dir = path.dirname(currentFile)
  // 兼容源码运行（server/）与 esbuild 打包后运行（dist/server/）
  if (path.basename(dir) === "server" && path.basename(path.dirname(dir)) === "dist") {
    return path.resolve(dir, "..", "..")
  }
  return path.resolve(dir, "..")
}

/**
 * 解析命令行中的 --data_dir 参数或回退默认持久化目录
 * @param argv - 进程启动参数列表
 * @returns 数据目录绝对路径
 */
export function resolveDataDir(argv: string[] = process.argv.slice(2)): string {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg.startsWith("--data_dir=")) {
      const value = arg.slice("--data_dir=".length).trim()
      if (value) return path.resolve(value)
    }
    if (arg === "--data_dir" && argv[i + 1]) {
      const value = argv[i + 1].trim()
      if (value) return path.resolve(value)
    }
  }
  return path.join(os.homedir(), ".gemini", "config", "plugin-data", "teambition-plan-hub")
}

/**
 * 生成默认配置对象
 * @returns 初始化的默认配置
 */
function createDefaultConfig(): PluginConfig {
  return {
    teambitionToken: "",
    teambitionEndpoint: DEFAULT_ENDPOINT,
    localProjects: [],
    projectBindings: {},
    defaultPageSize: DEFAULT_PAGE_SIZE,
    defaultStatusNames: [],
  }
}

/**
 * 对本地项目列表做基础清洗与去重
 * @param projects - 原始本地项目列表
 * @returns 规范化后的本地项目列表
 */
function normalizeLocalProjects(projects: unknown): LocalProjectItem[] {
  if (!Array.isArray(projects)) return []
  const seenPaths = new Set<string>()
  const result: LocalProjectItem[] = []
  for (const item of projects) {
    if (!item || typeof item !== "object") continue
    const raw = item as Record<string, unknown>
    const rawPath = typeof raw.path === "string" ? raw.path.trim() : ""
    const rawName = typeof raw.name === "string" ? raw.name.trim() : ""
    if (!rawPath) continue
    const resolvedPath = path.resolve(rawPath)
    if (seenPaths.has(resolvedPath)) continue
    seenPaths.add(resolvedPath)
    const id =
      typeof raw.id === "string" && raw.id.trim()
        ? raw.id.trim()
        : `proj-${result.length + 1}-${path.basename(resolvedPath)}`
    result.push({
      id,
      name: rawName || path.basename(resolvedPath),
      path: resolvedPath,
    })
  }
  return result
}

/**
 * 对 Token 进行脱敏预览，避免向前端明文回传
 * @param token - 原始 User Token
 * @returns 脱敏字符串
 */
export function maskToken(token: string): string {
  const trimmed = token.trim()
  if (!trimmed) return ""
  if (trimmed.length <= 10) return `${trimmed.slice(0, 2)}***`
  return `${trimmed.slice(0, 6)}...${trimmed.slice(-4)}`
}

/**
 * 插件私有配置管理器（负责持久化到 ${PLUGIN_DATA}/config.json）
 */
export class ConfigStore {
  private readonly dataDir: string
  private readonly configPath: string
  private readonly seedPath: string

  constructor(dataDir: string = resolveDataDir()) {
    this.dataDir = dataDir
    this.configPath = path.join(this.dataDir, "config.json")
    this.seedPath = path.join(getPluginRoot(), ".seed-config.json")
    this.ensureInitialized()
  }

  /**
   * 确保持久化目录存在，并执行首次种子配置迁移（迁移后删除种子文件）
   */
  private ensureInitialized(): void {
    fs.mkdirSync(this.dataDir, { recursive: true, mode: 0o700 })
    if (!fs.existsSync(this.configPath) && fs.existsSync(this.seedPath)) {
      try {
        const raw = fs.readFileSync(this.seedPath, "utf8")
        const parsed = JSON.parse(raw) as Partial<PluginConfig>
        this.writeRawConfig(this.mergeConfig(createDefaultConfig(), parsed))
        fs.unlinkSync(this.seedPath)
      } catch (err) {
        console.error("[teambition-plan-hub] 迁移种子配置失败:", err)
      }
    }
  }

  /**
   * 合并并校验配置字段
   * @param base - 基础配置
   * @param patch - 待覆盖的字段补丁
   * @returns 合并后的完整配置
   */
  private mergeConfig(base: PluginConfig, patch: Partial<PluginConfig>): PluginConfig {
    const nextToken =
      typeof patch.teambitionToken === "string" ? patch.teambitionToken.trim() : base.teambitionToken
    const nextEndpoint =
      typeof patch.teambitionEndpoint === "string" && patch.teambitionEndpoint.trim()
        ? patch.teambitionEndpoint.trim()
        : base.teambitionEndpoint
    const nextProjects =
      patch.localProjects !== undefined
        ? normalizeLocalProjects(patch.localProjects)
        : base.localProjects
    const nextBindings =
      patch.projectBindings && typeof patch.projectBindings === "object"
        ? Object.fromEntries(
            Object.entries(patch.projectBindings)
              .filter(([k, v]) => Boolean(k) && typeof v === "string" && v.trim())
              .map(([k, v]) => [k, path.resolve(v.trim())]),
          )
        : base.projectBindings
    const nextPageSize =
      typeof patch.defaultPageSize === "number" && Number.isFinite(patch.defaultPageSize)
        ? Math.max(1, Math.min(50, Math.floor(patch.defaultPageSize)))
        : base.defaultPageSize
    const nextStatusNames = Array.isArray(patch.defaultStatusNames)
      ? patch.defaultStatusNames.filter((s): s is string => typeof s === "string" && Boolean(s.trim()))
      : base.defaultStatusNames

    return {
      teambitionToken: nextToken,
      teambitionEndpoint: nextEndpoint,
      localProjects: nextProjects,
      projectBindings: nextBindings,
      defaultPageSize: nextPageSize,
      defaultStatusNames: nextStatusNames,
    }
  }

  /**
   * 以 0600 权限原子写入配置文件
   * @param config - 完整配置对象
   */
  private writeRawConfig(config: PluginConfig): void {
    fs.mkdirSync(this.dataDir, { recursive: true, mode: 0o700 })
    const tmpPath = `${this.configPath}.tmp-${process.pid}`
    fs.writeFileSync(tmpPath, JSON.stringify(config, null, 2), { encoding: "utf8", mode: 0o600 })
    fs.renameSync(tmpPath, this.configPath)
    fs.chmodSync(this.configPath, 0o600)
  }

  /**
   * 读取完整配置（仅服务端内部使用）
   * @returns 当前完整配置
   */
  public getConfig(): PluginConfig {
    if (!fs.existsSync(this.configPath)) {
      const defaults = createDefaultConfig()
      this.writeRawConfig(defaults)
      return defaults
    }
    try {
      const raw = fs.readFileSync(this.configPath, "utf8")
      const parsed = JSON.parse(raw) as Partial<PluginConfig>
      return this.mergeConfig(createDefaultConfig(), parsed)
    } catch (err) {
      console.error("[teambition-plan-hub] 读取配置失败，使用默认配置:", err)
      return createDefaultConfig()
    }
  }

  /**
   * 获取脱敏配置（安全返回给前端 UI）
   * @returns 不含明文 Token 的设置视图
   */
  public getMaskedSettings(): MaskedPluginSettings {
    const cfg = this.getConfig()
    return {
      hasToken: Boolean(cfg.teambitionToken),
      tokenPreview: maskToken(cfg.teambitionToken),
      teambitionEndpoint: cfg.teambitionEndpoint,
      localProjects: cfg.localProjects.map((proj) => ({
        ...proj,
        exists: isExistingDir(proj.path),
      })),
      projectBindings: cfg.projectBindings,
      defaultPageSize: cfg.defaultPageSize,
      defaultStatusNames: cfg.defaultStatusNames,
    }
  }

  /**
   * 更新并持久化配置；若未传 teambitionToken 或传空串，则保留原有 Token
   * @param patch - 待更新配置项
   * @returns 更新后的脱敏设置
   */
  public saveSettings(patch: Partial<PluginConfig>): MaskedPluginSettings {
    const current = this.getConfig()
    const cleanPatch: Partial<PluginConfig> = { ...patch }
    if (typeof cleanPatch.teambitionToken === "string" && !cleanPatch.teambitionToken.trim()) {
      delete cleanPatch.teambitionToken
    }
    const merged = this.mergeConfig(current, cleanPatch)
    this.writeRawConfig(merged)
    return this.getMaskedSettings()
  }
}
