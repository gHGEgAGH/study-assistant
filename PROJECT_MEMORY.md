# PROJECT_MEMORY — Stepwise（研途智测 · study-assistant）

> 给 AI 的项目长期记忆（对话时和 README.md 一起挂成全局文件）。
> README.md 管「是什么 / 怎么跑」，本文件管「做到哪了 / 下一步 / 别踩坑」。
> 最后更新：2026-12-27

## 快照

- **项目**：Stepwise —— 面向数学一 / 英语一 / 408 的智能备考系统（出卷、拍照批改、错题本、复习调度、知识点 SRS、资料库 RAG）
- **仓库**：https://github.com/gHGEgAGH/study-assistant （公开）
- **本地副本**：`D:\MyWeChatAgent\AstrBot\data\workspaces\default_1906703778_FriendMessage_48116DD78DE10D0BC845D51B7E7ED187\repos\study-assistant`（唯一本地副本，含 node_modules 与 `.env`）
- **线上**：https://study-assistant-31g4.onrender.com/ （Render Web Service `study-assistant`，Singapore / Free；push `main` 自动部署；Free 档会休眠，本机计划任务 StepwiseKeepAlive 每 10 分钟探 `/healthz`）
- **用户**：陆贞亮（个人项目：自用 + 作品集；他本人考研 11408）

<!-- AUTO:PROJECT_MEMORY:START -->
- **当前 HEAD**：`c29027e`（2026-12-31）feat(stepwise): Batch 6 — GAP-12 全局检索 + GAP-13 作文趋势/语料收藏 + GAP-14 倒计时阶段/.ics + GAP-11 政治入口
- **代码规模**：84 个文件 / 80,756 行（`src/`+`server/`，不含测试）；单测 11 个文件 / 72 个 `test()` 块
- **后端路由**：112 条；**前端组件**：35 个
- **迁移文件**：`20261225_f05_recompute_schedule_state.sql`、`20261225_gap01_exam_submissions.sql`、`20261225_srs_phase1.sql`、`20261230_batch1_gap03_variant_writeback.sql`、`20261230_batch2_sheet_grader_source.sql`、`20261230_batch5_past_exam_logs_and_reports.sql`、`20261231_user_profiles.sql`
- **单测命令**：`npx tsx --test server/batch5.test.ts server/batch6.test.ts server/examPostProcess.test.ts server/reviewScheduler.test.ts server/sheetGrader.test.ts server/srsPhase2.test.ts server/srsPhase3.test.ts server/srsScheduler.test.ts server/studyAgent.test.ts server/userProfile.test.ts server/variantWriteback.test.ts`
- **最近提交**：
  - `c29027e` 2026-12-31 feat(stepwise): Batch 6 — GAP-12 全局检索 + GAP-13 作文趋势/语料收藏 + GAP-14 倒计时阶段/.ics + GAP-11 政治入口
  - `deae08a` 2026-12-30 docs: auto-sync README & PROJECT_MEMORY [skip ci] [skip render]
  - `78a372d` 2026-12-31 feat(stepwise): Batch 5 — GAP-08 考纲热力图 + GAP-06 真题打卡 + GAP-10 Streak/180天热力图/报告持久化
  - `d752db5` 2026-12-30 docs: auto-sync README & PROJECT_MEMORY [skip ci] [skip render]
  - `09338bc` 2026-12-31 feat(stepwise): 顶栏用户头像+用户名 / 个人资料（user_profiles + 头像上传裁剪）
  - `cf2ca2a` 2026-12-30 docs: auto-sync README & PROJECT_MEMORY [skip ci] [skip render]

> 本区块由 `scripts/sync_project_docs.mjs` 自动生成，请勿手改。
<!-- AUTO:PROJECT_MEMORY:END -->

## 技术栈与目录

- 前端：React 19 + TS 7 + Vite 8 + Tailwind 4 + vite-plugin-pwa；`src/components/*` 各功能页、`src/lib/*` API/调度/工具
- 后端：Express 4 单入口 `server.ts`（约 20 万字符）+ `server/*.ts` 模块（llm / supabase / studyRoutes / srsRoutes / examAgent / gradingAgent / advisorAgent / essayAgent / studyAgent / reviewScheduler / srsScheduler / rag / webSearch）
- 数据：Supabase（Postgres + Auth + Storage + RLS）；`supabase_schema.sql` 全量 + `supabase_migrations/` 增量 3 个（都已在 SQL Editor 执行过）
- 模型：DeepSeek（OpenAI 兼容，`LLM_PROVIDER/LLM_BASE_URL/LLM_API_KEY/LLM_TEXT_MODEL/LLM_VISION_MODEL/LLM_AUDIO_MODEL`）
- 移动端：`native-shell/capacitor` Capacitor Android 壳（`com.stepwise.app`），WebView 加载线上站点
- 部署：`render.yaml`（build `npm install --include=dev && npm run build`，start `node server.ts`）

## 数据 / 账号关键信息

- 用户 Supabase auth uid（题库/真题数据挂在它名下）：`07cf7341-63b6-413b-a58b-60a952ada03f`
- 历年真题：`past_exam_papers` 60 套（数一 2006–2026、英一 2006–2026、408 2009–2026，原卷无解析）；配图 123 张在 Storage 公开 bucket `past-exam-assets`（`cs408/<year>/qNN.png`、`math1/<year>/qNN.ext`）；正文里「（图略）」已全部换成图
- 迁移（手动在 Supabase SQL Editor 执行，跑之前先在 Chrome 9333 的 ChromeCNKI 资料目录登录）：`20261225_f05_recompute_schedule_state.sql`、`20261225_gap01_exam_submissions.sql`、`20261225_srs_phase1.sql`
- 真机/线上验证常用：Chrome CDP 9333（ChromeCNKI 资料目录已登录 Supabase）

## 进度（已完成）

- 出卷 / 批改 / 错题本 / 督学站 / 资料库 / 作文批改 / 计时倒计时 / PWA（前几轮已上线）
- 一轮 UX + 后端可靠性 + Android 壳加固（`89f8aa2`，APK v1.2，versionCode 3）
- F-05 复习调度 RPC 对齐 TS（`8f53a02`）
- GAP 功能缺口一轮（`def68cb`）：成绩单 `exam_submissions` + 分科曲线、随题追问 `/api/tutor/ask`、剖析转错题、复习回写、督学站日期切换/逾期处理、错题本搜索筛选导出、拍照核验
- 408 题图渲染（`4ca0a37`）：Mermaid 懒加载 + Markdown 表格 + HTTPS 图片通道；PWA 资源 CacheFirst（`5ed842c`）
- SRS Phase 1 MVP（`54a7b37`）：`knowledge_cards` / `knowledge_card_reviews` + RPC `srs_submit_review`；`src/lib/srsScheduler.ts` 改良 SM-2（ease 1.50–2.80、steps 10min/1d、max 180 天、逾期 1.5x 封顶、leech lapses>=6）；`server/srsRoutes.ts`（queue/reviews/cards/cards/batch/cards/from-wrong/from-weak-point/cards/:id/stats/prefs）；`KnowledgeDeckTab` / `KnowledgeReviewSession`；错题本/薄弱点「转记忆卡」；`/api/public-config` 探测 `srsReady=true`

## 验证命令与基线

```bash
npm run lint    # tsc --noEmit
npm run build   # vite build（package.json 的 build 只跑 vite build，不跑 tsc）
npx tsx --test server/*.test.ts   # 全部单测（bash；PowerShell 用自动快照里的完整命令）
```
线上自检：`/healthz` 200；`/api/public-config` 里 `srsReady: true`；未登录访问 `/api/srs/queue` 应 401。

## 别踩的坑

- **单测**：必须 `npx tsx --test server/*.test.ts`；直接 `node --test` 跑 `studyAgent.test.ts` 会因 supabase-js 类型导入报 SyntaxError
- **.env 不入库**：Supabase + LLM key 在仓库根 `.env`（已 gitignore），另存 `D:\keys\study-assistant-keys.json`；不要写进代码或提交
- **DB 改动**：新建 `supabase_migrations/*.sql` + 同步 `supabase_schema.sql` + 去 Supabase SQL Editor 手动执行（Chrome 9333 已登录），不执行接口会 500
- **push main 会触发 Render 自动部署**：改完记得确认部署状态（/healthz 200、线上 bundle 含新文案）
- **APK**：`native-shell/capacitor/android`，`gradlew.bat assembleRelease`（`JAVA_HOME=D:\Android\Androidstidio\jbr`，`ANDROID_HOME=D:\Android\Sdk`，`keystore.properties` 被 gitignore）；用 `@capacitor/assets generate` 换图标后必须手动重写 `mipmap-anydpi-v26/ic_launcher*.xml`（否则引用缺失资源）；APK v1.2 在 `downloads\Stepwise-v1.2-release.apk`
- **PWA**：资源走 `vite-plugin-pwa` 缓存，改线上后用户端可能要刷新/等 SW 更新
- **依赖构建环境**：本机 npm 要走代理 `127.0.0.1:7892`（自由猫）
- **模型**：DeepSeek 文本/视觉/音频共用 `deepseek-flash`；别往接口里灌超长上下文（贵）

## 下一步（待办）

1. SRS Phase 2：AI 从教辅提炼知识点卡；卡片导入导出；离线
2. SRS Phase 3：与督学站 / 学习分析联动
3. GAP-03 遗留：变式卷批改回写复习
4. 后续新增功能参考 `bridge/reports/stepwise_功能缺口分析_20261225.md`（工作区报告，不在 repo）

## 约定

- 动手前先复述理解 + 计划，等用户确认再做
- 改完跑 lint + build + tsx 测试；push 前确认会触发 Render 部署
- 文档口径：不写考研 / GPA（简历口径）
