# Stepwise

面向数学一、英语一与 408 的智能备考助手：阶段出卷、拍照批改、错题归档、复习调度与知识点间隔重复记忆。

**在线体验**：https://study-assistant-31g4.onrender.com/ （Render Free 档，冷启动约 30–60 秒）
**兜底探活**：`GET /healthz`

## 仓库快照

<!-- AUTO:README:START -->
- **最新提交**：`c29027e` · 2026-12-31 · feat(stepwise): Batch 6 — GAP-12 全局检索 + GAP-13 作文趋势/语料收藏 + GAP-14 倒计时阶段/.ics + GAP-11 政治入口
- **代码规模**：`src/` + `server/` 业务代码 84 个文件 / 80,756 行；单测 11 个文件 / 72 个 `test()` 块
- **后端路由**：112 条（`server.ts` + `server/*.ts`）
- **前端组件**：35 个（`src/components/*.tsx`）
- **数据迁移**：`supabase_migrations/` 共 7 个文件
- **关键依赖**：react ^19.0.1 · vite ^8.3.0 · express ^4.21.2 · typescript ^7.0.2 · @supabase/supabase-js ^2.120.0 · mermaid ^11 · @google/genai ^3.8.0 · katex ^0.19.1
- **最近提交**：
  - `c29027e` 2026-12-31 feat(stepwise): Batch 6 — GAP-12 全局检索 + GAP-13 作文趋势/语料收藏 + GAP-14 倒计时阶段/.ics + GAP-11 政治入口
  - `deae08a` 2026-12-30 docs: auto-sync README & PROJECT_MEMORY [skip ci] [skip render]
  - `78a372d` 2026-12-31 feat(stepwise): Batch 5 — GAP-08 考纲热力图 + GAP-06 真题打卡 + GAP-10 Streak/180天热力图/报告持久化
  - `d752db5` 2026-12-30 docs: auto-sync README & PROJECT_MEMORY [skip ci] [skip render]
  - `09338bc` 2026-12-31 feat(stepwise): 顶栏用户头像+用户名 / 个人资料（user_profiles + 头像上传裁剪）
  - `cf2ca2a` 2026-12-30 docs: auto-sync README & PROJECT_MEMORY [skip ci] [skip render]

> 本区块由 `scripts/sync_project_docs.mjs` 自动生成（GitHub Actions 每次 push 后自动跑），请勿手改。
<!-- AUTO:README:END -->

## 功能

- **智能出卷 / 模拟考**：按科目、阶段、知识点生成试卷（异步 job），支持 LaTeX（KaTeX）公式、Mermaid 图、Markdown 表格与 HTTPS 题图。
- **历年真题库**：数学一 2006–2026、英语一 2006–2026、408 2009–2026 共 60 套原卷（不含解析），408/数学真题配图存 Supabase Storage。
- **拍照批改**：上传手写答卷照片 → 多模态批改 → 错题入库；「确认交卷并归档成绩单」写入 `exam_submissions`，学习分析页看分科成绩曲线。
- **错题本**：搜索 / 知识点筛选 / 导出 PDF / 盲测定级（recall 回写）/ 一键转记忆卡。
- **随题追问**：任意题目打开追问答疑抽屉（`POST /api/tutor/ask`）。
- **复习调度（督学站）**：每日任务 + 昨天/今天/明天切换、逾期任务顺延 / 完成 / 放弃、复习间隔阶梯（`reviewScheduler.ts` 与 DB RPC 对齐）。
- **知识点间隔重复（SRS）**：改良 SM-2 调度（ease 1.5–2.8、学习步 10min/1d、三档 again/hard/good、最长 180 天）、今日翻卡 + 卡库管理、错题/薄弱点转卡。
- **资料库**：PDF 导入 → 分页 / OCR → 切块 → 检索（RAG）。
- **其他**：作文批改、语音输入（ASR）、番茄钟 / 计时、考研倒计时、学习分析、PWA 离线缓存、自定义图标与壁纸。

## 技术栈

| 层 | 技术 |
|---|---|
| 前端 | React 19 + TypeScript 7 + Vite 8 + Tailwind CSS 4 + vite-plugin-pwa（KaTeX / Mermaid / jsPDF / lucide-react） |
| 后端 | Express 4（`server.ts` 主入口 + `server/*.ts` 分模块），Node 24，用 `tsx` 直接跑 TS |
| 数据 | Supabase（Postgres + Auth + Storage + RLS） |
| 模型 | DeepSeek（OpenAI 兼容接口，`server/llm.ts` 统一封装文本 / 视觉 / 音频）；也保留 `@google/genai` 适配 |
| 部署 | Render Web Service（Singapore，Free），push `main` 自动部署 |
| 移动端 | Capacitor Android 壳（`native-shell/capacitor`，appId `com.stepwise.app`）+ PWA |

## 目录结构

```
server.ts                  Express 主入口：路由 + 静态资源 / Vite 中间件
server/
  llm.ts                   LLM 适配层（文本 / 视觉 / 转写 / JSON 解析）
  supabase.ts              鉴权与 Supabase 客户端
  studyRoutes.ts           学习计划 / 任务 / 薄弱点 / 错题等
  srsRoutes.ts             SRS 卡片 / 队列 / 复习 / 统计
  examAgent.ts / gradingAgent.ts / advisorAgent.ts / essayAgent.ts / studyAgent.ts
  reviewScheduler.ts / srsScheduler.ts   复习调度纯函数（与前端共享）
  rag.ts                   PDF OCR / 切块 / 检索
src/
  App.tsx                  主壳与视图路由
  components/              各功能面板（出卷 / 批改 / 错题本 / 督学 / 翻卡 / 资料库 …）
  lib/                     API 封装、SRS 调度、真题蓝图、学科、PWA / 主题等
supabase_migrations/       一次性 SQL 迁移（在 Supabase SQL Editor 手动执行）
supabase_schema.sql        全量 schema
native-shell/capacitor/    Android 套壳工程
render.yaml                Render 部署配置
```

## 本地运行

```bash
npm install
cp .env.example .env       # 填 Supabase 与 LLM 的 key
npm run dev                # tsx server.ts（开发模式：Express 挂 Vite 中间件，默认 3000 端口）
npm run build              # vite build → dist/
NODE_ENV=production node server.ts   # 生产模式：服务 dist/ + API
```

## 环境变量

| 变量 | 说明 |
|---|---|
| `SUPABASE_URL` / `SUPABASE_ANON_KEY` / `SUPABASE_SERVICE_ROLE_KEY` | Supabase 配置（service_role 只在服务端用） |
| `LLM_PROVIDER` / `LLM_BASE_URL` / `LLM_API_KEY` | 文本模型（默认 DeepSeek，`https://api.deepseek.com`） |
| `LLM_TEXT_MODEL` / `LLM_VISION_MODEL` / `LLM_AUDIO_MODEL` | 文本 / 视觉 / 语音转写模型名 |

本地 `.env` 已被 gitignore；Render 上同名变量在服务 Environment 里配置。

## 数据库

- `supabase_schema.sql`：全量 schema（15 节）。
- `supabase_migrations/`：增量迁移，**需要到 Supabase SQL Editor 手动执行**：
  - `20261225_f05_recompute_schedule_state.sql`（复习调度重算 RPC）
  - `20261225_gap01_exam_submissions.sql`（成绩单表）
  - `20261225_srs_phase1.sql`（SRS 表 + RPC `srs_submit_review`）
- Storage 公开 bucket `past-exam-assets`：历年真题配图（`cs408/<year>/qNN.png`、`math1/<year>/qNN.ext`）。

## 测试

```bash
npm run lint   # tsc --noEmit
npx tsx --test server/*.test.ts   # 全部单测（bash；PowerShell 不支持通配符时用下方自动区里的完整命令）
```

<!-- AUTO:README-TESTS:START -->
- **当前单测**：11 个文件 / 72 个 `test()` 块
  - `server/batch5.test.ts`：7 个
  - `server/batch6.test.ts`：7 个
  - `server/examPostProcess.test.ts`：9 个
  - `server/reviewScheduler.test.ts`：6 个
  - `server/sheetGrader.test.ts`：4 个
  - `server/srsPhase2.test.ts`：5 个
  - `server/srsPhase3.test.ts`：7 个
  - `server/srsScheduler.test.ts`：11 个
  - `server/studyAgent.test.ts`：6 个
  - `server/userProfile.test.ts`：5 个
  - `server/variantWriteback.test.ts`：5 个
- **一键命令**：`npx tsx --test server/batch5.test.ts server/batch6.test.ts server/examPostProcess.test.ts server/reviewScheduler.test.ts server/sheetGrader.test.ts server/srsPhase2.test.ts server/srsPhase3.test.ts server/srsScheduler.test.ts server/studyAgent.test.ts server/userProfile.test.ts server/variantWriteback.test.ts`
<!-- AUTO:README-TESTS:END -->

> 不要用 `node --test` 直接跑 `studyAgent.test.ts`（supabase-js 类型导入会报 SyntaxError），要用 `tsx --test`。

## 部署

- **Render**：`render.yaml` 蓝图（region singapore，plan free，build `npm install --include=dev && npm run build`，start `node server.ts`）；push `main` 自动部署。
- **Android**：`native-shell/capacitor` 用 Capacitor 打包，WebView 加载线上站点（改线上即生效，不必重发 APK）；发版需重新 `gradlew.bat assembleRelease` 并签名。

## 已知限制

- Render Free 实例会休眠，冷启动 30–60 秒（由本机计划任务每 10 分钟探活 `/healthz` 兜底）。
- 2024–2026 数学真题来自 JIHT 结构化源，个别符号与官方排版有差异。
