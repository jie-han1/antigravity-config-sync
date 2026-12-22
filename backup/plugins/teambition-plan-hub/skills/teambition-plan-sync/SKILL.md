---
name: teambition-plan-sync
description: >-
  当用户需要对接 Teambition、打开 Teambition 计划联动面板、从指定 Teambition 项目筛选任务并在指定本地项目的 teambitionPlan/ 目录生成研发计划、按计划审查执行代码变更、或在人工验收后修改 Teambition 任务状态时使用本技能。
user-invocable: true
---

# Teambition 任务与本地 `teambitionPlan/` 计划闭环工作流

本技能配合 `teambition-plan-hub` 插件提供的人机协同闭环工作流。

## 核心工具

所有工具均由插件内嵌的 `hub` MCP Server 提供：

- `open_teambition_hub`：打开/刷新交互式「Teambition 计划」面板（支持传入 `projectPath`、`tbProjectId`、`tab`）。
- `get_teambition_task_detail`：按 `taskId` 拉取 Teambition 任务完整描述、状态、优先级、标签与链接。
- `list_project_plans`：扫描指定本地项目 `teambitionPlan/` 目录，获取已有计划与 `existingTaskIds`。
- `save_project_plan`：在指定本地项目 `teambitionPlan/` 目录创建/更新标准计划文件（`teambitionPlan/<taskId>-<简短标题>.md`）；支持传入 `taskIds`（多任务合并计划覆盖的全部任务 ID）与 `relatedTasks`（关联任务摘要），保存合并计划时会自动安全清理被吸收的旧 `draft` 草稿。
- `set_project_plan_status`：精确更新计划文件的 `planStatus` 与执行记录，不破坏人工编辑的正文。

---

## 场景一：打开交互式筛选面板

当用户说“打开 Teambition 计划联动面板”“帮我筛选 Teambition 任务”但尚未指定具体 `taskId` 时：

1. 直接调用 `open_teambition_hub`（若已知当前工作区路径可传入 `projectPath`）。
2. 提示用户可在打开的侧边栏面板中：
   - 手动筛选 Teambition 项目、工作流状态（单选）与关键词（默认每页 10 条），支持全选、查看详情与批量修改状态；
   - 勾选任务后配置「单项目 / 双端」、指定目标本地目录并补充需求说明，一键派发生成计划；
   - 在「计划管理」审查、执行并手动修改任务状态。

---

## 场景二：生成或细化计划（Plan / Refine Draft）

当收到插件面板派发的“细化计划”指令、用户说“细化 `teambitionPlan` 目录中待细化的计划”，或用户直接要求为某些 `taskId` 生成计划到 `<projectPath>/teambitionPlan/` 时：

### 情况 A：细化已落盘的草稿计划（`planStatus: "draft"`）

1. 调用 `list_project_plans({ projectPath })` 找出所有 `planStatus === "draft"`（或用户指定的）计划文件。
2. 使用 `read_file` 读取草稿文件全文，**完整保留**其中的任务原文、补充需求说明、任务图片/附件清单、评论摘要、`scope` 与 `companionProjectPath`（如需要最新附件签名或详情可再调 `get_teambition_task_detail`）。
3. 进入下方「只读调研目标代码库」→「多任务智能合并与独立拆分规范」→「写入独立计划文件」流程，补全「代码影响范围」「实施步骤」「风险与待确认事项」「自测与人工验收清单」，调用 `save_project_plan` 覆写或合并为最终计划并将 `planStatus` 设为 `"pending_review"`。

### 多任务智能合并与独立拆分规范（选了多个任务时必读）

当一次涉及多个任务（无论来自多份待细化草稿，还是从零生成多条任务）时，**必须结合目标代码库分析任务间是否存在逻辑交叉**，切勿机械全合并或机械全拆分：
1. **判定为「有逻辑交叉」（应合并为同一份组合计划）**：
   - 修改同一组件、同一页面/路由、同一接口/Store/工具函数；或存在先后依赖、共享数据结构、UI 布局/交互联动、同一需求拆出的前后关联子任务。
   - 合并做法：以首条任务 ID 作为主 `taskId`，调用 `save_project_plan` 时**必须传入**：
     - `taskIds`: 包含本组全部关联任务 ID 的数组；
     - `relatedTasks`: 本组每条关联任务的 `{ taskId, title, taskUrl, tbStatusId, tbStatusName, priority, executor }` 摘要数组；
     - `title`: 概括整组联动需求的组合标题；
     - `planStatus`: `"pending_review"`；
     - `bodyMarkdown`: 在「包含任务清单」逐条列明每个任务原文/附件要点，在「逻辑交叉点与联动说明」写清共改模块与协调方案，再统一给出「代码影响范围」「实施步骤」与逐条覆盖的「自测与人工验收清单」。
   - 系统在保存合并计划时，会自动安全清理同目录中已被该合并计划完全包含的旧 `draft` 草稿文件，无需手动 `rm`。
2. **判定为「无关联」（应保持各自独立计划）**：
   - 涉及完全不相干的业务模块、页面或技术点，代码路径与数据流无交集，彼此独立上线互不影响。
   - 独立做法：分别调用 `save_project_plan` 各自细化为独立计划文件（不传多条 `taskIds`）。
3. **跨组混合场景**：若一次选了 3+ 个任务（例如 A 和 B 有交叉、C 无关联），应将 A+B 合并为 1 份计划、C 保留为 1 份独立计划，并在审查汇总表中明确列出分组结果及合并/拆分理由。

### 情况 B：从零生成新计划

1. **确认保存目录与需求范围（单项目 / 双端）**：
   - 无论选择「单项目」还是「双端」，**都只在用户指定的单个目标项目 `projectPath/teambitionPlan/` 中生成一份计划文件**，不要在关联另一端目录重复创建计划。
   - 调用 `list_project_plans({ projectPath })` 检查是否已存在同 `taskId` 计划。
2. **拉取任务详情并吸收补充说明**：
   - 对每个 `taskId` 调用 `get_teambition_task_detail({ taskId })` 获取完整任务描述（`content`、`note`、`attachments`、`comments`、`tfsId`、`tfsName`、`priorityName`、`executorName`、`tagNames`）。
   - 若用户提供了**补充说明内容**，必须将其完整记录到计划文件的「补充需求说明」小节，并在调研与实施步骤中优先落实。
3. **只读调研目标代码库**：
   - 若目标项目中存在 `AGENTS.md` 或 `.agents/skills/` 规范，先阅读并遵循其工程规范。
   - 若为**双端需求（`scope="dual"`）**，除主项目外还需参考关联另一端项目目录（如 `companionProjectPath`），调研两端受影响文件、接口与组件差异（Element Plus vs Vant、`px` vs `rem` 等），并在计划中写明**执行阶段将加载并遵循 `change-application-for-multiple-projects` 技能联动修改两端**。
   - **禁止在此阶段修改任何业务代码**。
   - **`/grill-me` 决策对齐**：
     - 凡能通过阅读代码库直接确认的事实，必须自行查证，不向用户提问；
     - 若存在代码库无法确定、需求表述歧义或设计分支取舍的点，按 `/grill-me` 规范调用 `ask_question` **每次只问一个问题并附上推荐方案**，沿依赖分支逐项达成共识后再写入最终计划（即使开启了「立即执行」，也须先完成关键决策对齐再动代码）。
4. **写入独立计划文件**：
   - 参照 [计划正文模板](./references/plan-template.md) 组织内容，包含可点击的 `[文件名](file:///...)` 影响范围、分步实施细节、风险与人工验收清单。
     - 调用 `save_project_plan` 写入 `<projectPath>/teambitionPlan/<taskId>-<简短标题>.md`：
       - 单项目传入 `scope: "single"`；
       - 双端需求传入 `scope: "dual"`（及 `companionProjectPath`，若已提供）；
       - 若未开启「立即执行」，`planStatus` 固定设为 `"pending_review"`。
5. **审查门禁（区分默认审查模式 vs 立即执行模式）**：
   - **默认模式（未开启「立即执行」）**：
     - 输出本次生成的计划汇总表（含可点击的 `file://` 本地计划链接和 Teambition 原任务链接）。
     - **立即停下等待人工审查**，明确告知用户可在插件面板「计划管理」中点击「打开审查」直接查看/修改计划文件，确认后再点击「执行计划」。
   - **立即执行模式（用户指令明确授权“细化后无需审查立即执行”，或草稿 Frontmatter 含 `autoExecute: "true"`）**：
     - 仍须先完成只读调研并调用 `save_project_plan` 写入完整细化后的计划（保证可追溯）；
     - 随后**跳过人工审查等待**，直接衔接下方「场景三」执行代码修改、窄范围验证并将计划状态更新为 `"pending_acceptance"`；
     - 例外：若调研中发现重大需求歧义、破坏性数据变更或高风险影响，仍应主动暂停向用户确认；
     - **即使开启立即执行，执行完成后仍须严守「验收门禁」**：绝不在未经人工验收前自动修改 Teambition 远端状态或删除本地 `teambitionPlan/` 文件。

---

## 场景三：按已审查的计划执行开发（Execute）

当收到插件面板派发的“执行计划”指令，或用户明确批准执行 `<projectPath>/teambitionPlan/<taskId>-...md` 时：

1. **标记执行中**：
   - 调用 `set_project_plan_status({ projectPath, taskId, planStatus: "in_progress" })`。
2. **读取完整计划（尊重人工修改）并判断双端联动**：
   - 使用 `read_file` 读取对应的 `teambitionPlan/<taskId>-*.md` 全文，严格以人工审查修改后的最新版本为准。
   - **双端联动触发**：若计划 Frontmatter 为 `scope: "dual"` 或正文标注为「双端需求」，**必须先读取并遵循 `change-application-for-multiple-projects` 技能**，按双端规范同步修改 PC 端与手机端代码，确保业务逻辑、命名与设计一致并正确适配两端 UI/尺寸差异。
   - **`/grill-me` 实施前确认**：若发现计划中仍有未决分支、边界歧义，或当前代码现状与计划假设不一致，先按 `/grill-me` 调用 `ask_question` 逐个提问并给出推荐方案，确认后再实施代码修改。
3. **实施代码修改与窄范围验证**：
   - 按计划实施变更，遵守目标项目的规范（例如禁止主动执行 `build:prod` / `build:upload`）。
   - 执行必要的窄范围检查（如 `pnpm run typecheck` 或受影响模块的诊断检查）。
4. **进入待人工验收态**：
   - 调用 `set_project_plan_status({ projectPath, taskId, planStatus: "pending_acceptance", executionSummary: "..." })`，在 `executionSummary` 中写明改动文件清单（双端改动须分别列出）、验证命令与结果。
5. **验收门禁（严禁越权改远端状态或删计划）**：
   - **绝不**在未经人工验收前自动修改 Teambition 任务状态，也**绝不**私自删除本地 `teambitionPlan/` 文件。
   - 向用户汇报改动结果与人工验收要点，引导用户在插件面板「计划管理」点击「验收并改状态」手动选择目标状态完成闭环。
