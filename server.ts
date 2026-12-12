import 'dotenv/config';
import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import path from 'path';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import {
  getAdminSupabase,
  getSupabaseConfig,
  requireAuth,
  AuthenticatedRequest,
} from './server/supabase.ts';
import {
  getLlmCapabilities,
  generateJson,
  generateWithVision,
  parseJsonSafely,
  transcribeAudioWithGemini,
  ProviderChoice,
} from './server/llm.ts';
import { ocrPdfPageImage, ocrPdfPageBatch, chunkDocument } from './server/rag.ts';
import { generateExamWorkflow } from './server/examAgent.ts';
import { gradeAnswerWorkflow, upsertWeakPoint } from './server/gradingAgent.ts';
import {
  analyzeExternalProblemWorkflow,
  generateTargetedReviewWorkflow,
} from './server/advisorAgent.ts';

const PORT = Number(process.env.PORT) || 3000;
const VALID_SUBJECTS = new Set(['数学一', '英语一', '408']);
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_ICON_FILES = new Set(['180.png', '192.png', '512.png', 'maskable-512.png']);

function sanitizeProvider(val: unknown): ProviderChoice {
  if (val === 'gemini' || val === 'openai_compatible') return val;
  return 'auto';
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '50mb' }));

  // Serve local pdf.js CMaps & standard fonts so PDF parsing never stalls on external CDNs
  app.use(
    '/pdfjs-cmaps',
    express.static(path.resolve(process.cwd(), 'node_modules/pdfjs-dist/cmaps'), {
      maxAge: '7d',
    })
  );
  app.use(
    '/pdfjs-fonts',
    express.static(path.resolve(process.cwd(), 'node_modules/pdfjs-dist/standard_fonts'), {
      maxAge: '7d',
    })
  );

  // ---------------------------------------------------------------------------
  // Public Config, Schema & Health Endpoints (Zero secrets exposed)
  // ---------------------------------------------------------------------------
  app.get('/api/public-config', async (_req, res) => {
    const sb = getSupabaseConfig();
    const llm = getLlmCapabilities();
    let schemaReady = false;
    let materialColsReady = false;
    let gradingDraftsReady = false;
    let schemaCheckError = '';

    if (sb.configured) {
      try {
        const admin = getAdminSupabase();
        const { error } = await admin.from('exams').select('id').limit(1);
        if (!error) {
          schemaReady = true;
          const [matCheck, chunkCheck, draftCheck] = await Promise.all([
            admin.from('materials').select('id, book_name, char_count').limit(1),
            admin.from('material_chunks').select('id, chapter').limit(1),
            admin.from('grading_drafts').select('id').limit(1),
          ]);
          materialColsReady = !matCheck.error && !chunkCheck.error;
          gradingDraftsReady = !draftCheck.error;
        } else {
          schemaCheckError = error.message;
        }
      } catch (err) {
        schemaCheckError = err instanceof Error ? err.message : '数据库连接检查失败';
      }
    }

    res.json({
      supabaseConfigured: sb.configured,
      supabaseClientConfigured: sb.clientConfigured,
      supabaseUrl: sb.url,
      supabaseAnonKey: sb.anonKey,
      schemaReady,
      materialColsReady,
      gradingDraftsReady,
      schemaCheckError,
      llm,
    });
  });

  app.get('/api/schema-sql', (_req, res) => {
    try {
      const schemaPath = path.resolve(process.cwd(), 'supabase_schema.sql');
      const sql = fs.readFileSync(schemaPath, 'utf-8');
      res.type('text/plain').send(sql);
    } catch {
      res.status(404).send('-- supabase_schema.sql not found');
    }
  });

  // ---------------------------------------------------------------------------
  // Tab 1: Materials (RAG Ingestion) & Exam Generation
  // ---------------------------------------------------------------------------
  app.get('/api/materials', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const admin = getAdminSupabase();
      const subject = typeof req.query.subject === 'string' ? req.query.subject : '';
      let query = admin
        .from('materials')
        .select('*')
        .eq('user_id', req.authUser!.id)
        .order('created_at', { ascending: false });

      if (VALID_SUBJECTS.has(subject)) {
        query = query.eq('subject', subject);
      }

      const { data, error } = await query;
      if (error) throw new Error(error.message);
      res.json({ materials: data || [] });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '读取教辅列表失败' });
    }
  });

  // Per-page scanned/formula PDF OCR via configured Vision model (original PDF never stored)
  app.post('/api/materials/ocr-page', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { imageBase64, mimeType, bookName, pageNum, providerChoice } = req.body as {
        imageBase64?: string;
        mimeType?: string;
        bookName?: string;
        pageNum?: number;
        providerChoice?: unknown;
      };

      if (!imageBase64 || !mimeType) {
        res.status(400).json({ error: '缺少页面图像数据。' });
        return;
      }

      const cleanBase64 = imageBase64.replace(/^data:image\/\w+;base64,/, '');
      const markdown = await ocrPdfPageImage({
        base64Image: cleanBase64,
        mimeType,
        bookName: String(bookName || '考研教辅').slice(0, 80),
        pageNum: Math.max(1, Number(pageNum) || 1),
        provider: sanitizeProvider(providerChoice),
      });

      res.json({ markdown });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '页面识图提取失败';
      const status = msg.includes('503') ? 503 : msg.includes('429') ? 429 : 500;
      res.status(status).json({ error: msg });
    }
  });

  // Multi-page batch OCR endpoint (cuts HTTP round-trips and Vision API calls in half)
  app.post('/api/materials/ocr-batch', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { pages, bookName, providerChoice } = req.body as {
        pages?: Array<{ pageNum?: number; imageBase64?: string; mimeType?: string }>;
        bookName?: string;
        providerChoice?: unknown;
      };

      if (!Array.isArray(pages) || pages.length === 0) {
        res.status(400).json({ error: '缺少批量页面图像数据。' });
        return;
      }

      const validPages = pages
        .slice(0, 3)
        .filter((p) => p && typeof p.imageBase64 === 'string' && typeof p.mimeType === 'string')
        .map((p, idx) => ({
          pageNum: Math.max(1, Number(p.pageNum) || idx + 1),
          base64Image: String(p.imageBase64).replace(/^data:image\/\w+;base64,/, ''),
          mimeType: String(p.mimeType || 'image/jpeg'),
        }));

      if (validPages.length === 0) {
        res.status(400).json({ error: '未检测到有效的页面图像。' });
        return;
      }

      const results = await ocrPdfPageBatch({
        pages: validPages,
        bookName: String(bookName || '考研教辅').slice(0, 80),
        provider: sanitizeProvider(providerChoice),
      });

      res.json({ results });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '批量识图提取失败';
      const status = msg.includes('503') ? 503 : msg.includes('429') ? 429 : 500;
      res.status(status).json({ error: msg });
    }
  });

  // Client-extracted Markdown/text ingestion (1200-1500 char blocks, zero binary stored)
  app.post('/api/materials/ingest-init', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { bookName, filename, subject, defaultChapter, fileType, summary } = req.body as {
        bookName?: string;
        filename?: string;
        subject?: string;
        defaultChapter?: string;
        fileType?: string;
        summary?: string;
      };

      const subj = String(subject || '').trim();
      if (!VALID_SUBJECTS.has(subj)) {
        res.status(400).json({ error: '科目必须为 数学一、英语一 或 408。' });
        return;
      }
      const cleanBookName = String(bookName || filename || '')
        .replace(/\u0000/g, '')
        .trim();
      if (!cleanBookName) {
        res.status(400).json({ error: '请填写书名或文件名。' });
        return;
      }
      const cleanFilename = String(filename || cleanBookName).replace(/\u0000/g, '').trim();
      const cleanChapter =
        String(defaultChapter || '全书综合').replace(/\u0000/g, '').trim() || '全书综合';

      const admin = getAdminSupabase();
      const { data: materialRow, error: matErr } = await admin
        .from('materials')
        .insert({
          user_id: req.authUser!.id,
          filename: cleanFilename,
          book_name: cleanBookName,
          subject: subj,
          unit_tag: cleanChapter,
          file_type: String(fileType || 'pdf-text').slice(0, 24),
          chunk_count: 0,
          char_count: 0,
          summary: String(summary || '')
            .replace(/\s+/g, ' ')
            .replace(/\u0000/g, '')
            .slice(0, 180),
        })
        .select()
        .single();

      if (matErr || !materialRow) {
        throw new Error(matErr?.message || '初始化教辅记录失败');
      }

      res.json({ materialId: materialRow.id });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '初始化入库失败' });
    }
  });

  app.post('/api/materials/ingest-batch', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { materialId, chapter, textSegment, startIndex } = req.body as {
        materialId?: string;
        chapter?: string;
        textSegment?: string;
        startIndex?: number;
      };

      if (!materialId || typeof textSegment !== 'string') {
        res.status(400).json({ error: '缺少批次参数。' });
        return;
      }

      const admin = getAdminSupabase();
      const { data: materialRow, error: findErr } = await admin
        .from('materials')
        .select('*')
        .eq('id', materialId)
        .eq('user_id', req.authUser!.id)
        .single();

      if (findErr || !materialRow) {
        res.status(404).json({ error: '未找到对应的教辅记录或无权操作。' });
        return;
      }

      const cleanChapter =
        String(chapter || materialRow.unit_tag || '未分章节')
          .replace(/\u0000/g, '')
          .trim() || '未分章节';

      const chunks = chunkDocument(textSegment, 1400, 120);
      if (chunks.length === 0) {
        res.json({ insertedCount: 0, insertedChars: 0, nextIndex: Number(startIndex) || 0 });
        return;
      }

      const baseIdx = Math.max(0, Number(startIndex) || 0);
      const batchChars = chunks.reduce((sum, c) => sum + c.content.length, 0);

      const chunkRecords = chunks.map((c) => ({
        user_id: req.authUser!.id,
        material_id: materialRow.id,
        subject: materialRow.subject,
        unit_tag: cleanChapter,
        chapter: cleanChapter,
        filename: materialRow.book_name || materialRow.filename,
        chunk_index: baseIdx + c.index,
        content: c.content,
        keywords: c.keywords,
      }));

      const insertPromises = [];
      for (let i = 0; i < chunkRecords.length; i += 250) {
        const batch = chunkRecords.slice(i, i + 250);
        insertPromises.push(
          admin.from('material_chunks').insert(batch).then(({ error: chunkErr }) => {
            if (chunkErr) {
              throw new Error(`切片入库失败：${chunkErr.message}`);
            }
          })
        );
      }
      await Promise.all(insertPromises);

      res.json({
        insertedCount: chunks.length,
        insertedChars: batchChars,
        nextIndex: baseIdx + chunks.length,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '批次切片写入失败' });
    }
  });

  app.post('/api/materials/ingest-finalize', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { materialId } = req.body as { materialId?: string };
      if (!materialId) {
        res.status(400).json({ error: '缺少 materialId。' });
        return;
      }

      const admin = getAdminSupabase();
      const { data: materialRow, error } = await admin
        .from('materials')
        .select('*')
        .eq('id', materialId)
        .eq('user_id', req.authUser!.id)
        .single();

      if (error || !materialRow) {
        res.status(404).json({ error: '未找到教辅记录。' });
        return;
      }

      // Authoritative count recalculation from material_chunks so parallel ingest-batch calls are race-free
      const { data: insertedRows, error: countErr } = await admin
        .from('material_chunks')
        .select('content')
        .eq('material_id', materialRow.id)
        .eq('user_id', req.authUser!.id)
        .limit(25000);

      if (countErr) throw new Error(countErr.message);

      const finalChunkCount = (insertedRows || []).length;
      const finalCharCount = (insertedRows || []).reduce(
        (sum, row) => sum + (row.content || '').length,
        0
      );

      if (finalChunkCount <= 0) {
        await admin.from('materials').delete().eq('id', materialRow.id);
        res.status(400).json({ error: '未能从文件中提取到有效切片内容。' });
        return;
      }

      const { data: updatedMaterial, error: updErr } = await admin
        .from('materials')
        .update({ chunk_count: finalChunkCount, char_count: finalCharCount })
        .eq('id', materialRow.id)
        .eq('user_id', req.authUser!.id)
        .select()
        .single();

      if (updErr || !updatedMaterial) {
        throw new Error(updErr?.message || '更新教辅统计信息失败');
      }

      res.json({ material: updatedMaterial });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '完成入库失败' });
    }
  });

  app.get('/api/materials/:id/chapters', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const admin = getAdminSupabase();
      const { data: materialRow, error: matErr } = await admin
        .from('materials')
        .select('*')
        .eq('id', req.params.id)
        .eq('user_id', req.authUser!.id)
        .single();

      if (matErr || !materialRow) {
        res.status(404).json({ error: '未找到教辅文档。' });
        return;
      }

      const { data: chunkRows, error: chunkErr } = await admin
        .from('material_chunks')
        .select('id, chapter, unit_tag, chunk_index, content')
        .eq('material_id', materialRow.id)
        .eq('user_id', req.authUser!.id)
        .order('chunk_index', { ascending: true });

      if (chunkErr) throw new Error(chunkErr.message);

      const chapterMap = new Map<
        string,
        {
          chapter: string;
          chunkCount: number;
          charCount: number;
          chunks: Array<{ id: string; chunk_index: number; content: string }>;
        }
      >();

      for (const row of chunkRows || []) {
        const ch = (row.chapter || row.unit_tag || '未分章节').trim() || '未分章节';
        if (!chapterMap.has(ch)) {
          chapterMap.set(ch, {
            chapter: ch,
            chunkCount: 0,
            charCount: 0,
            chunks: [],
          });
        }
        const entry = chapterMap.get(ch)!;
        entry.chunkCount += 1;
        entry.charCount += (row.content || '').length;
        entry.chunks.push({
          id: row.id,
          chunk_index: row.chunk_index,
          content: row.content,
        });
      }

      res.json({
        material: materialRow,
        chapters: Array.from(chapterMap.values()),
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '读取章节列表失败' });
    }
  });

  app.delete('/api/materials/:id/chapters', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { chapters } = req.body as { chapters?: string[] };
      if (!Array.isArray(chapters) || chapters.length === 0) {
        res.status(400).json({ error: '请先选择要删除的章节。' });
        return;
      }

      const admin = getAdminSupabase();
      const { data: materialRow, error: matErr } = await admin
        .from('materials')
        .select('*')
        .eq('id', req.params.id)
        .eq('user_id', req.authUser!.id)
        .single();

      if (matErr || !materialRow) {
        res.status(404).json({ error: '未找到教辅文档。' });
        return;
      }

      const { error: delErr } = await admin
        .from('material_chunks')
        .delete()
        .eq('material_id', materialRow.id)
        .eq('user_id', req.authUser!.id)
        .in('chapter', chapters);

      if (delErr) throw new Error(delErr.message);

      // Recalculate remaining chunk_count and char_count
      const { data: remaining, error: remErr } = await admin
        .from('material_chunks')
        .select('content')
        .eq('material_id', materialRow.id)
        .eq('user_id', req.authUser!.id);

      if (remErr) throw new Error(remErr.message);

      const newChunkCount = (remaining || []).length;
      const newCharCount = (remaining || []).reduce(
        (sum, row) => sum + (row.content || '').length,
        0
      );

      if (newChunkCount === 0) {
        await admin
          .from('materials')
          .delete()
          .eq('id', materialRow.id)
          .eq('user_id', req.authUser!.id);
        res.json({ deletedBook: true, chunkCount: 0, charCount: 0 });
        return;
      }

      await admin
        .from('materials')
        .update({ chunk_count: newChunkCount, char_count: newCharCount })
        .eq('id', materialRow.id)
        .eq('user_id', req.authUser!.id);

      res.json({
        deletedBook: false,
        chunkCount: newChunkCount,
        charCount: newCharCount,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '删除指定章节失败' });
    }
  });

  app.delete('/api/materials/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const admin = getAdminSupabase();
      const { error } = await admin
        .from('materials')
        .delete()
        .eq('id', req.params.id)
        .eq('user_id', req.authUser!.id);

      if (error) throw new Error(error.message);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '删除教辅失败' });
    }
  });

  app.get('/api/exams', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const admin = getAdminSupabase();
      const { data: exams, error } = await admin
        .from('exams')
        .select('*')
        .eq('user_id', req.authUser!.id)
        .neq('units', '手动录入')
        .order('created_at', { ascending: false });

      if (error) throw new Error(error.message);
      res.json({ exams: exams || [] });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '读取试卷列表失败' });
    }
  });

  app.get('/api/exams/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const admin = getAdminSupabase();
      const { data: exam, error: examErr } = await admin
        .from('exams')
        .select('*')
        .eq('id', req.params.id)
        .eq('user_id', req.authUser!.id)
        .single();

      if (examErr || !exam) {
        res.status(404).json({ error: '未找到该试卷。' });
        return;
      }

      const { data: questions, error: qErr } = await admin
        .from('questions')
        .select('*')
        .eq('exam_id', exam.id)
        .eq('user_id', req.authUser!.id)
        .order('q_num', { ascending: true });

      if (qErr) throw new Error(qErr.message);
      res.json({ exam, questions: questions || [] });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '读取试卷详情失败' });
    }
  });

  app.patch('/api/exams/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const examId = String(req.params.id || '').trim();
      if (!UUID_REGEX.test(examId)) {
        res.status(400).json({ error: '无效的试卷 ID。' });
        return;
      }

      const rawTitle = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
      if (!rawTitle) {
        res.status(400).json({ error: '试卷大标题不能为空。' });
        return;
      }
      if (rawTitle.length > 160) {
        res.status(400).json({ error: '试卷大标题请控制在 160 字以内。' });
        return;
      }

      const admin = getAdminSupabase();
      const { data: exam, error } = await admin
        .from('exams')
        .update({ title: rawTitle })
        .eq('id', examId)
        .eq('user_id', req.authUser!.id)
        .select('*')
        .single();

      if (error || !exam) {
        res.status(404).json({ error: error?.message || '未找到该试卷或无权修改。' });
        return;
      }

      res.json({ exam });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '更新试卷标题失败' });
    }
  });

  app.post('/api/exams/bulk-delete', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const rawIds = Array.isArray(req.body?.examIds) ? req.body.examIds : [];
      const validIds = Array.from(
        new Set(
          rawIds
            .map((v: unknown) => String(v || '').trim())
            .filter((v: string) => UUID_REGEX.test(v))
        )
      ) as string[];

      if (validIds.length === 0) {
        res.status(400).json({ error: '请选择至少一份有效试卷进行删除。' });
        return;
      }
      if (validIds.length > 50) {
        res.status(400).json({ error: '单次最多支持批量删除 50 份试卷。' });
        return;
      }

      const admin = getAdminSupabase();
      const userId = req.authUser!.id;

      // Cascade clean grading drafts (ignore if grading_drafts table isn't migrated yet)
      const { error: draftErr } = await admin
        .from('grading_drafts')
        .delete()
        .in('exam_id', validIds)
        .eq('user_id', userId);
      if (draftErr && !draftErr.message.includes('grading_drafts')) {
        throw new Error(draftErr.message);
      }

      // Explicitly clean linked questions (which cascades to wrong_questions)
      const { error: qErr } = await admin
        .from('questions')
        .delete()
        .in('exam_id', validIds)
        .eq('user_id', userId);
      if (qErr) throw new Error(qErr.message);

      const { data: deletedRows, error: examErr } = await admin
        .from('exams')
        .delete()
        .in('id', validIds)
        .eq('user_id', userId)
        .select('id');

      if (examErr) throw new Error(examErr.message);
      const deletedIds = (deletedRows || []).map((row) => String(row.id));
      res.json({ ok: true, deletedIds, deletedCount: deletedIds.length });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '批量删除试卷失败' });
    }
  });

  app.delete('/api/exams/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const admin = getAdminSupabase();
      const { error } = await admin
        .from('exams')
        .delete()
        .eq('id', req.params.id)
        .eq('user_id', req.authUser!.id);

      if (error) throw new Error(error.message);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '删除试卷失败' });
    }
  });

  interface ExamGenJobState {
    id: string;
    userId: string;
    status: 'running' | 'done' | 'error';
    stageIndex: number;
    stageLabel: string;
    pct: number;
    result?: Awaited<ReturnType<typeof generateExamWorkflow>>;
    errorMessage?: string;
    createdAt: number;
    updatedAt: number;
  }

  const examGenJobStore = new Map<string, ExamGenJobState>();

  function pruneOldExamJobs() {
    const cutoff = Date.now() - 60 * 60 * 1000;
    for (const [id, job] of examGenJobStore.entries()) {
      if (job.updatedAt < cutoff) {
        examGenJobStore.delete(id);
      }
    }
  }

  function buildExamWorkflowInput(userId: string, body: Record<string, unknown>) {
    const {
      subject,
      units,
      materialIds,
      durationMin,
      difficulty,
      questionCount,
      allocationMode,
      questionCounts,
      useWeb,
      mode,
      reviewStrategy,
      wrongQuestionIds,
      providerChoice,
    } = body;

    const subj = String(subject || '');
    if (!VALID_SUBJECTS.has(subj)) {
      throw new Error('请选择有效科目：数学一、英语一或 408。');
    }

    const validMode: '单元测验' | '错题回顾' | '错题重练' | '全书考核' | '查漏验收' =
      mode === '错题回顾' ||
      mode === '错题重练' ||
      mode === '全书考核' ||
      mode === '查漏验收'
        ? mode
        : '单元测验';

    const cleanUnits =
      String(units || '').trim() ||
      (validMode === '错题回顾'
        ? '历史错题回顾'
        : validMode === '全书考核'
        ? '全书考核（真题对标）'
        : '全书（已入库全部内容）');

    const parsedCounts =
      questionCounts && typeof questionCounts === 'object' && !Array.isArray(questionCounts)
        ? (questionCounts as Record<string, number>)
        : undefined;

    return {
      userId,
      subject: subj as '数学一' | '英语一' | '408',
      units: cleanUnits,
      materialIds: Array.isArray(materialIds) ? materialIds.map(String) : undefined,
      durationMin: Math.max(15, Math.min(240, Number(durationMin) || 90)),
      difficulty: (difficulty === '基础' || difficulty === '真题' ? difficulty : '强化') as
        | '基础'
        | '强化'
        | '真题',
      questionCount: questionCount ? Number(questionCount) : undefined,
      allocationMode: (allocationMode === 'custom' ? 'custom' : 'auto') as 'auto' | 'custom',
      questionCounts: parsedCounts,
      useWeb: Boolean(useWeb),
      mode: validMode,
      reviewStrategy: (reviewStrategy === 'variant' ? 'variant' : 'original') as
        | 'original'
        | 'variant',
      wrongQuestionIds: Array.isArray(wrongQuestionIds)
        ? wrongQuestionIds.map(String)
        : undefined,
      providerChoice: sanitizeProvider(providerChoice),
    };
  }

  app.post('/api/exams/generate', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const workflowInput = buildExamWorkflowInput(
        req.authUser!.id,
        (req.body || {}) as Record<string, unknown>
      );
      const result = await generateExamWorkflow(workflowInput);
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '智能出卷失败';
      const status = msg.includes('请选择有效科目') ? 400 : 500;
      res.status(status).json({ error: msg });
    }
  });

  app.post('/api/exams/generate-async', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      pruneOldExamJobs();
      const workflowInput = buildExamWorkflowInput(
        req.authUser!.id,
        (req.body || {}) as Record<string, unknown>
      );

      const jobId = crypto.randomUUID();
      const now = Date.now();
      const job: ExamGenJobState = {
        id: jobId,
        userId: req.authUser!.id,
        status: 'running',
        stageIndex: 0,
        stageLabel: '检索本地教辅与考纲资料...',
        pct: 12,
        createdAt: now,
        updatedAt: now,
      };
      examGenJobStore.set(jobId, job);

      setImmediate(async () => {
        try {
          const result = await generateExamWorkflow({
            ...workflowInput,
            onProgress: (info) => {
              job.stageIndex = info.stageIndex;
              job.stageLabel = info.stageLabel;
              job.pct = info.pct;
              job.updatedAt = Date.now();
            },
          });
          job.status = 'done';
          job.stageIndex = 3;
          job.stageLabel = '试卷生成完成';
          job.pct = 100;
          job.result = result;
          job.updatedAt = Date.now();
        } catch (err) {
          job.status = 'error';
          job.errorMessage = err instanceof Error ? err.message : '智能出卷失败';
          job.updatedAt = Date.now();
        }
      });

      res.status(202).json({
        jobId: job.id,
        status: job.status,
        stageIndex: job.stageIndex,
        stageLabel: job.stageLabel,
        pct: job.pct,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '启动出卷任务失败';
      const status = msg.includes('请选择有效科目') ? 400 : 500;
      res.status(status).json({ error: msg });
    }
  });

  app.get('/api/exams/jobs/:id', requireAuth, (req: AuthenticatedRequest, res) => {
    const job = examGenJobStore.get(req.params.id);
    if (!job || job.userId !== req.authUser!.id) {
      res.status(404).json({
        error: '服务端刚才发生重启或任务已过期，出卷任务已中断，请点击重试。',
        restarted: true,
      });
      return;
    }

    if (job.status === 'done' && job.result) {
      res.json({
        jobId: job.id,
        status: job.status,
        stageIndex: job.stageIndex,
        stageLabel: job.stageLabel,
        pct: job.pct,
        result: job.result,
      });
      return;
    }

    if (job.status === 'error') {
      res.json({
        jobId: job.id,
        status: job.status,
        stageIndex: job.stageIndex,
        stageLabel: job.stageLabel,
        pct: job.pct,
        errorMessage: job.errorMessage || '智能出卷失败',
      });
      return;
    }

    res.json({
      jobId: job.id,
      status: job.status,
      stageIndex: job.stageIndex,
      stageLabel: job.stageLabel,
      pct: job.pct,
    });
  });

  // ---------------------------------------------------------------------------
  // Tab 2: Answer Grading (Text Steps or Optional Handwritten Photo)
  // ---------------------------------------------------------------------------
  app.post('/api/grade', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { questionId, answerText, imageBase64, mimeType, providerChoice } = req.body as {
        questionId?: string;
        answerText?: string;
        imageBase64?: string;
        mimeType?: string;
        providerChoice?: unknown;
      };

      if (!questionId) {
        res.status(400).json({ error: '请选择要批改的题目。' });
        return;
      }

      if ((!answerText || !answerText.trim()) && (!imageBase64 || !mimeType)) {
        res.status(400).json({ error: '请输入你的作答内容，或上传手写答题照片。' });
        return;
      }

      const cleanBase64 = imageBase64
        ? imageBase64.replace(/^data:image\/\w+;base64,/, '')
        : undefined;
      const result = await gradeAnswerWorkflow({
        userId: req.authUser!.id,
        questionId,
        answerText: answerText?.trim(),
        imageBase64: cleanBase64,
        mimeType: cleanBase64 ? mimeType : undefined,
        providerChoice: sanitizeProvider(providerChoice),
      });

      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '作答批改失败' });
    }
  });

  // Persistent Grading Drafts (gracefully falls back to client sessionStorage if table not migrated yet)
  app.get('/api/grading-drafts', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const examId = typeof req.query.examId === 'string' ? req.query.examId.trim() : '';
      if (!examId) {
        res.status(400).json({ error: '缺少 examId 参数。' });
        return;
      }

      const admin = getAdminSupabase();
      const { data, error } = await admin
        .from('grading_drafts')
        .select('draft_json, updated_at')
        .eq('user_id', req.authUser!.id)
        .eq('exam_id', examId)
        .maybeSingle();

      if (error) {
        if (error.code === '42P01' || error.code === 'PGRST205' || error.message.includes('grading_drafts')) {
          res.json({ draft: null, tableMissing: true });
          return;
        }
        throw new Error(error.message);
      }

      res.json({ draft: data?.draft_json || null, updatedAt: data?.updated_at || null });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '读取批改草稿失败' });
    }
  });

  app.put('/api/grading-drafts', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { examId, draft } = req.body as { examId?: string; draft?: unknown };
      if (!examId || !draft || typeof draft !== 'object') {
        res.status(400).json({ error: '缺少草稿参数。' });
        return;
      }

      const admin = getAdminSupabase();
      const { error } = await admin.from('grading_drafts').upsert(
        {
          user_id: req.authUser!.id,
          exam_id: examId,
          draft_json: draft,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'user_id,exam_id' }
      );

      if (error) {
        if (error.code === '42P01' || error.code === 'PGRST205' || error.message.includes('grading_drafts')) {
          res.json({ ok: true, tableMissing: true });
          return;
        }
        throw new Error(error.message);
      }

      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '保存批改草稿失败' });
    }
  });

  // ---------------------------------------------------------------------------
  // Tab 3: Wrong Questions Notebook & Variant Re-Practice Exam
  // ---------------------------------------------------------------------------
  app.get('/api/wrong-questions', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const admin = getAdminSupabase();
      const subject = typeof req.query.subject === 'string' ? req.query.subject : '';
      const status = typeof req.query.status === 'string' ? req.query.status : '';

      let query = admin
        .from('wrong_questions')
        .select('*, questions(id, exam_id, q_num, q_type, knowledge_point, difficulty, stem, options_json, answer, analysis)')
        .eq('user_id', req.authUser!.id)
        .order('created_at', { ascending: false });

      if (VALID_SUBJECTS.has(subject)) {
        query = query.eq('subject', subject);
      }
      if (status === '待巩固' || status === '已重练' || status === '已掌握') {
        query = query.eq('mastery_status', status);
      }

      const { data, error } = await query;
      if (error) throw new Error(error.message);

      // Generate short-lived signed URLs for handwritten answer images
      const enriched = await Promise.all(
        (data || []).map(async (item) => {
          let signedImageUrl = '';
          if (item.user_image_path) {
            const { data: signed } = await admin.storage
              .from('kaoyan-uploads')
              .createSignedUrl(item.user_image_path, 3600);
            signedImageUrl = signed?.signedUrl || '';
          }
          return {
            ...item,
            signed_image_url: signedImageUrl,
          };
        })
      );

      res.json({ wrongQuestions: enriched });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '读取错题本失败' });
    }
  });

  app.patch('/api/wrong-questions/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { mastery_status, error_reason } = req.body as {
        mastery_status?: string;
        error_reason?: string;
      };

      const updates: Record<string, string> = {};
      if (mastery_status !== undefined) {
        if (
          mastery_status !== '待巩固' &&
          mastery_status !== '已重练' &&
          mastery_status !== '已掌握'
        ) {
          res.status(400).json({ error: '无效的掌握状态。' });
          return;
        }
        updates.mastery_status = mastery_status;
      }

      if (error_reason !== undefined) {
        const cleanReason = String(error_reason).trim().slice(0, 60);
        if (!cleanReason) {
          res.status(400).json({ error: '错误分类标签不能为空。' });
          return;
        }
        updates.error_reason = cleanReason;
      }

      if (Object.keys(updates).length === 0) {
        res.status(400).json({ error: '请提供要更新的状态或错因分类。' });
        return;
      }

      const admin = getAdminSupabase();
      const { data, error } = await admin
        .from('wrong_questions')
        .update(updates)
        .eq('id', req.params.id)
        .eq('user_id', req.authUser!.id)
        .select('*, questions(id, exam_id, q_num, q_type, knowledge_point, difficulty, stem, options_json, answer, analysis)')
        .single();

      if (error) throw new Error(error.message);
      res.json({ wrongQuestion: data });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '更新错题信息失败' });
    }
  });

  // Helper: Diagnose student's thought process & auto-classify error category
  async function diagnoseWrongThought(params: {
    subject: '数学一' | '英语一' | '408';
    stem: string;
    answer: string;
    analysis: string;
    knowledgePoint: string;
    thoughtProcess: string;
    providerChoice?: ProviderChoice;
  }) {
    const systemInstruction = `你是考研【${params.subject}】思维诊断与错因归类专家。
请阅读原题干、参考答案解析（如有）与学生填写的「解题思路与错误过程」，完成两件事：
1. 针对学生卡壳或误判的那一步，给出清晰、精准、可落地的纠正反馈（数学公式用 LaTeX $...$ 或 $$...$$，408 代码用代码块）。
2. 自动提炼最准确的错因主分类（必须从以下标签中选一个最匹配的：概念混淆 | 计算失误 | 边界遗漏 | 审题偏差 | 步骤缺失 | 方法低效 | 知识盲区）并写一句避坑提示。
必须严格返回合法 JSON：
{
  "errorCategory": "概念混淆",
  "feedback": "分点阐述错在哪里、正确切入思路及防错验证点",
  "pitfallNote": "一句话精炼避坑笔记",
  "refinedKnowledgePoint": "核心考点名称（若原考点明确则保持一致）"
}`;

    const prompt = `【科目】：${params.subject}
【原考点】：${params.knowledgePoint || '综合考点'}
【题干】：
${params.stem}
${params.answer && params.answer !== '纸质作答 / 待核对参考答案' ? `\n【参考答案】：${params.answer}` : ''}
${params.analysis ? `\n【已知解析】：${params.analysis}` : ''}

【学生填写的解题思路与错误过程】：
${params.thoughtProcess}

请严格按 JSON 输出诊断反馈与错因分类：`;

    const res = await generateJson<{
      errorCategory?: string;
      feedback?: string;
      pitfallNote?: string;
      refinedKnowledgePoint?: string;
    }>({
      systemInstruction,
      prompt,
      provider: params.providerChoice,
    });

    return {
      errorCategory: String(res.data?.errorCategory || '概念混淆').trim().slice(0, 30),
      feedback: String(res.data?.feedback || '').trim(),
      pitfallNote: String(res.data?.pitfallNote || '').trim(),
      refinedKnowledgePoint: String(res.data?.refinedKnowledgePoint || params.knowledgePoint || '综合考点')
        .trim()
        .slice(0, 80),
      usedProvider: res.usedProvider,
    };
  }

  // Submit or update student's thought process on a wrong question for AI diagnosis & auto-tagging
  app.post('/api/wrong-questions/:id/diagnose', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { thoughtProcess, providerChoice } = req.body as {
        thoughtProcess?: string;
        providerChoice?: unknown;
      };

      const cleanThought = String(thoughtProcess || '').trim();
      if (!cleanThought) {
        res.status(400).json({ error: '请先输入你的解题思路或卡壳出错过程。' });
        return;
      }

      const admin = getAdminSupabase();
      const { data: row, error: findErr } = await admin
        .from('wrong_questions')
        .select('*, questions(id, q_type, knowledge_point, stem, answer, analysis)')
        .eq('id', req.params.id)
        .eq('user_id', req.authUser!.id)
        .single();

      if (findErr || !row) {
        res.status(404).json({ error: '未找到该错题记录或无权操作。' });
        return;
      }

      const q = (row.questions || {}) as {
        knowledge_point?: string;
        stem?: string;
        answer?: string;
        analysis?: string;
      };

      const diagnosis = await diagnoseWrongThought({
        subject: row.subject as '数学一' | '英语一' | '408',
        stem: q.stem || row.unit_tag || '错题记录',
        answer: q.answer || '',
        analysis: q.analysis || '',
        knowledgePoint: q.knowledge_point || row.unit_tag || '',
        thoughtProcess: cleanThought,
        providerChoice: sanitizeProvider(providerChoice),
      });

      const mergedFeedback = [
        `【我的解题思路与错误过程】\n${cleanThought}`,
        `【AI 思路诊断与纠偏（${diagnosis.usedProvider} · 分类：${diagnosis.errorCategory}）】\n${diagnosis.feedback}`,
      ].join('\n\n');

      // Try saving optional thought_process column; gracefully omit if production DB hasn't migrated column yet
      let updatedRow: Record<string, unknown> | null = null;
      const firstAttempt = await admin
        .from('wrong_questions')
        .update({
          error_reason: diagnosis.errorCategory,
          ai_feedback: mergedFeedback,
          thought_process: cleanThought,
        })
        .eq('id', row.id)
        .eq('user_id', req.authUser!.id)
        .select('*, questions(id, exam_id, q_num, q_type, knowledge_point, difficulty, stem, options_json, answer, analysis)')
        .single();

      if (firstAttempt.error && firstAttempt.error.message.includes('thought_process')) {
        const fallbackAttempt = await admin
          .from('wrong_questions')
          .update({
            error_reason: diagnosis.errorCategory,
            ai_feedback: mergedFeedback,
          })
          .eq('id', row.id)
          .eq('user_id', req.authUser!.id)
          .select('*, questions(id, exam_id, q_num, q_type, knowledge_point, difficulty, stem, options_json, answer, analysis)')
          .single();
        if (fallbackAttempt.error) throw new Error(fallbackAttempt.error.message);
        updatedRow = fallbackAttempt.data;
      } else if (firstAttempt.error) {
        throw new Error(firstAttempt.error.message);
      } else {
        updatedRow = firstAttempt.data;
      }

      await upsertWeakPoint({
        userId: req.authUser!.id,
        subject: row.subject as '数学一' | '英语一' | '408',
        subModule: row.unit_tag || '错题思路复盘',
        knowledgePoint: diagnosis.refinedKnowledgePoint,
        pitfallNote: `[${diagnosis.errorCategory}] ${diagnosis.pitfallNote || cleanThought.slice(0, 80)}`,
        deltaMastery: -5,
      });

      res.json({
        wrongQuestion: updatedRow,
        diagnosis,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'AI 思路诊断失败' });
    }
  });

  // Shared executor for both synchronous repractice & background async repractice jobs
  async function executeRepracticeWorkflow(params: {
    userId: string;
    wrongQuestionIds: string[];
    providerChoice: ProviderChoice;
  }) {
    const admin = getAdminSupabase();
    const { data: rows, error } = await admin
      .from('wrong_questions')
      .select('*, questions(knowledge_point, stem, q_type)')
      .eq('user_id', params.userId)
      .in('id', params.wrongQuestionIds);

    if (error || !rows || rows.length === 0) {
      throw new Error('未找到选中的错题记录。');
    }

    const targetSubject = rows[0].subject as '数学一' | '英语一' | '408';
    const points = Array.from(
      new Set(
        rows.map(
          (r) =>
            (r.questions as { knowledge_point?: string } | null)?.knowledge_point ||
            r.unit_tag ||
            '高频错题'
        )
      )
    ).join('、');

    const extraGuidance = rows
      .map(
        (r, i) =>
          `错题 ${i + 1}（考点：${
            (r.questions as { knowledge_point?: string } | null)?.knowledge_point || ''
          }，错因：${r.error_reason}）：\n原题：${(
            (r.questions as { stem?: string } | null)?.stem || ''
          ).slice(0, 260)}`
      )
      .join('\n\n');

    const generated = await generateExamWorkflow({
      userId: params.userId,
      subject: targetSubject,
      units: points,
      durationMin: Math.max(30, rows.length * 15),
      difficulty: '强化',
      questionCount: Math.min(10, Math.max(3, rows.length * 2)),
      useWeb: true,
      mode: '错题重练',
      providerChoice: params.providerChoice,
      extraGuidance: `请针对以下学生历史错题与易错根因，设计“同源考点变式题”，改变题设条件或设问角度以检验是否真正掌握：\n${extraGuidance}`,
    });

    await admin
      .from('wrong_questions')
      .update({ mastery_status: '已重练' })
      .eq('user_id', params.userId)
      .in('id', params.wrongQuestionIds);

    return generated;
  }

  // In-memory store synced with optional Supabase background_jobs table so tab switches & refreshes survive
  interface ServerJobState {
    id: string;
    userId: string;
    job_type: 'repractice';
    status: 'running' | 'done' | 'error';
    title: string;
    wrongQuestionIds: string[];
    examId?: string;
    examTitle?: string;
    questionCount?: number;
    errorMessage?: string;
    created_at: string;
    updated_at: string;
  }

  const jobStore = new Map<string, ServerJobState>();

  async function persistJobRecord(job: ServerJobState) {
    try {
      const admin = getAdminSupabase();
      await admin.from('background_jobs').upsert({
        id: job.id,
        user_id: job.userId,
        job_type: job.job_type,
        status: job.status,
        title: job.title,
        payload_json: { wrongQuestionIds: job.wrongQuestionIds },
        result_json: job.examId
          ? {
              examId: job.examId,
              examTitle: job.examTitle,
              questionCount: job.questionCount,
            }
          : {},
        error_message: job.errorMessage || '',
        created_at: job.created_at,
        updated_at: job.updated_at,
      });
    } catch {
      // Gracefully fall back to in-memory store if background_jobs SQL has not been applied yet
    }
  }

  app.post('/api/jobs/repractice', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { wrongQuestionIds, providerChoice } = req.body as {
        wrongQuestionIds?: string[];
        providerChoice?: unknown;
      };
      if (!Array.isArray(wrongQuestionIds) || wrongQuestionIds.length === 0) {
        res.status(400).json({ error: '请先勾选至少一道错题。' });
        return;
      }

      const cleanIds = wrongQuestionIds.map(String);
      const now = new Date().toISOString();
      const job: ServerJobState = {
        id: crypto.randomUUID(),
        userId: req.authUser!.id,
        job_type: 'repractice',
        status: 'running',
        title: `同源变式重练卷（${cleanIds.length} 道错题）`,
        wrongQuestionIds: cleanIds,
        created_at: now,
        updated_at: now,
      };
      jobStore.set(job.id, job);
      await persistJobRecord(job);

      const chosenProvider = sanitizeProvider(providerChoice);
      setImmediate(async () => {
        try {
          const generated = await executeRepracticeWorkflow({
            userId: job.userId,
            wrongQuestionIds: job.wrongQuestionIds,
            providerChoice: chosenProvider,
          });
          job.status = 'done';
          job.examId = generated.exam.id;
          job.examTitle = generated.exam.title;
          job.questionCount = generated.questions.length;
          job.updated_at = new Date().toISOString();
          await persistJobRecord(job);
        } catch (err) {
          job.status = 'error';
          job.errorMessage = err instanceof Error ? err.message : '生成变式重练卷失败';
          job.updated_at = new Date().toISOString();
          await persistJobRecord(job);
        }
      });

      res.status(202).json({
        job: {
          id: job.id,
          job_type: job.job_type,
          status: job.status,
          title: job.title,
          wrongQuestionIds: job.wrongQuestionIds,
          created_at: job.created_at,
          updated_at: job.updated_at,
        },
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '启动后台变式任务失败' });
    }
  });

  app.get('/api/jobs', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.authUser!.id;
      const merged = new Map<string, ServerJobState>();

      for (const j of jobStore.values()) {
        if (j.userId === userId) merged.set(j.id, j);
      }

      try {
        const admin = getAdminSupabase();
        const { data, error } = await admin
          .from('background_jobs')
          .select('*')
          .eq('user_id', userId)
          .order('created_at', { ascending: false })
          .limit(10);
        if (!error && Array.isArray(data)) {
          for (const row of data) {
            if (!merged.has(row.id)) {
              const payload = (row.payload_json || {}) as { wrongQuestionIds?: string[] };
              const result = (row.result_json || {}) as {
                examId?: string;
                examTitle?: string;
                questionCount?: number;
              };
              merged.set(row.id, {
                id: row.id,
                userId,
                job_type: 'repractice',
                status: row.status,
                title: row.title,
                wrongQuestionIds: payload.wrongQuestionIds || [],
                examId: result.examId,
                examTitle: result.examTitle,
                questionCount: result.questionCount,
                errorMessage: row.error_message || undefined,
                created_at: row.created_at,
                updated_at: row.updated_at,
              });
            }
          }
        }
      } catch {
        // Ignore if background_jobs table doesn't exist yet
      }

      const jobs = Array.from(merged.values())
        .sort((a, b) => (a.created_at < b.created_at ? 1 : -1))
        .slice(0, 10)
        .map(({ userId: _uid, ...rest }) => rest);

      res.json({ jobs });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '查询后台任务失败' });
    }
  });

  app.get('/api/jobs/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.authUser!.id;
      const mem = jobStore.get(req.params.id);
      if (mem && mem.userId === userId) {
        const { userId: _uid, ...rest } = mem;
        res.json({ job: rest });
        return;
      }

      const admin = getAdminSupabase();
      const { data: row, error } = await admin
        .from('background_jobs')
        .select('*')
        .eq('id', req.params.id)
        .eq('user_id', userId)
        .maybeSingle();

      if (error || !row) {
        res.status(404).json({ error: '未找到该后台任务。' });
        return;
      }

      const payload = (row.payload_json || {}) as { wrongQuestionIds?: string[] };
      const result = (row.result_json || {}) as {
        examId?: string;
        examTitle?: string;
        questionCount?: number;
      };
      res.json({
        job: {
          id: row.id,
          job_type: 'repractice',
          status: row.status,
          title: row.title,
          wrongQuestionIds: payload.wrongQuestionIds || [],
          examId: result.examId,
          examTitle: result.examTitle,
          questionCount: result.questionCount,
          errorMessage: row.error_message || undefined,
          created_at: row.created_at,
          updated_at: row.updated_at,
        },
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '获取任务详情失败' });
    }
  });

  app.post('/api/wrong-questions/repractice', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { wrongQuestionIds, providerChoice } = req.body as {
        wrongQuestionIds?: string[];
        providerChoice?: unknown;
      };
      if (!Array.isArray(wrongQuestionIds) || wrongQuestionIds.length === 0) {
        res.status(400).json({ error: '请先勾选至少一道错题。' });
        return;
      }

      const generated = await executeRepracticeWorkflow({
        userId: req.authUser!.id,
        wrongQuestionIds: wrongQuestionIds.map(String),
        providerChoice: sanitizeProvider(providerChoice),
      });

      res.json(generated);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '生成变式重练卷失败' });
    }
  });

  // Extract structured wrong-question fields from a photo screenshot
  app.post('/api/wrong-questions/extract-image', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { subject, imageBase64, mimeType, providerChoice } = req.body as {
        subject?: string;
        imageBase64?: string;
        mimeType?: string;
        providerChoice?: unknown;
      };

      const subj = VALID_SUBJECTS.has(String(subject)) ? String(subject) : '数学一';
      if (!imageBase64 || !mimeType) {
        res.status(400).json({ error: '请先上传题目图片。' });
        return;
      }

      const cleanBase64 = imageBase64.replace(/^data:image\/\w+;base64,/, '');
      const visionRes = await generateWithVision({
        systemInstruction: `你是考研【${subj}】错题录入整理助手。请精准识别图片中的题目与已知解答/笔记，整理为规范文本（数学公式使用 LaTeX $...$ / $$...$$，408 代码使用代码块）。
必须严格返回合法 JSON：
{
  "stem": "完整清晰的题干文本（含选项，如有）",
  "knowledgePoint": "核心考点名称（简明精准，15字以内）",
  "answer": "参考答案（若图片中未包含可留空或简写）",
  "analysis": "解题思路或已知解析（若图片中未包含可留空）"
}`,
        prompt: `请识别这张考研【${subj}】错题图片，提取题干、核心考点及答案解析（如有）：`,
        base64Data: cleanBase64,
        mimeType,
        provider: sanitizeProvider(providerChoice),
        jsonMode: true,
      });

      const parsed = parseJsonSafely<{
        stem?: string;
        knowledgePoint?: string;
        answer?: string;
        analysis?: string;
      }>(visionRes.text);

      res.json({
        stem: parsed.stem || '',
        knowledgePoint: parsed.knowledgePoint || '',
        answer: parsed.answer || '',
        analysis: parsed.analysis || '',
        usedProvider: visionRes.usedProvider,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '拍照识图提取错题失败' });
    }
  });

  // Manual Wrong Question Entry (zero-answer entry supported; optional thoughtProcess triggers AI diagnosis & auto-tagging)
  app.post('/api/wrong-questions/manual', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const {
        subject,
        unitTag,
        knowledgePoint,
        qType,
        stem,
        answer,
        analysis,
        errorReason,
        thoughtProcess,
        providerChoice,
        imageBase64,
        mimeType,
      } = req.body as {
        subject?: string;
        unitTag?: string;
        knowledgePoint?: string;
        qType?: string;
        stem?: string;
        answer?: string;
        analysis?: string;
        errorReason?: string;
        thoughtProcess?: string;
        providerChoice?: unknown;
        imageBase64?: string;
        mimeType?: string;
      };

      const subj = String(subject || '').trim() as '数学一' | '英语一' | '408';
      if (!VALID_SUBJECTS.has(subj)) {
        res.status(400).json({ error: '请选择有效科目：数学一、英语一或 408。' });
        return;
      }

      const cleanStem = String(stem || '').trim();
      if (!cleanStem) {
        res.status(400).json({ error: '请填写或提取错题题干内容。' });
        return;
      }

      let cleanKnowledge = String(knowledgePoint || unitTag || '手动录入考点').trim().slice(0, 80);
      const cleanUnit = String(unitTag || cleanKnowledge || '手动录入').trim().slice(0, 80);
      const cleanAnswer = String(answer || '').trim() || '纸质作答 / 待核对参考答案';
      const cleanAnalysis =
        String(analysis || '').trim() || '手动录入错题，建议补充解题思路调用 AI 诊断或直接生成同源变式重练。';
      let cleanReason = String(errorReason || '重点复盘').trim().slice(0, 60);
      const cleanThought = String(thoughtProcess || '').trim();
      const cleanQType = String(qType || '综合题').trim().slice(0, 24);

      let aiFeedbackBlock = `【手动录入错题】\n考点：${cleanKnowledge}\n错因归类：${cleanReason}`;
      let diagnosisPitfall = `手动录入错题（${cleanReason}）：${cleanStem.slice(0, 90)}`;

      if (cleanThought) {
        try {
          const diag = await diagnoseWrongThought({
            subject: subj,
            stem: cleanStem,
            answer: cleanAnswer,
            analysis: cleanAnalysis,
            knowledgePoint: cleanKnowledge,
            thoughtProcess: cleanThought,
            providerChoice: sanitizeProvider(providerChoice),
          });
          if (!errorReason || errorReason === '重点复盘' || errorReason === '手动录入重点复盘') {
            cleanReason = diag.errorCategory || cleanReason;
          }
          if (!knowledgePoint && diag.refinedKnowledgePoint) {
            cleanKnowledge = diag.refinedKnowledgePoint;
          }
          aiFeedbackBlock = [
            `【我的解题思路与错误过程】\n${cleanThought}`,
            `【AI 思路诊断与纠偏（${diag.usedProvider} · 分类：${cleanReason}）】\n${diag.feedback}`,
          ].join('\n\n');
          diagnosisPitfall = `[${cleanReason}] ${diag.pitfallNote || cleanThought.slice(0, 80)}`;
        } catch {
          aiFeedbackBlock = `【我的解题思路与错误过程】\n${cleanThought}\n\n【说明】错题已归档，可随时在错题卡片中点击「AI 诊断与归类」补充分析。`;
        }
      }

      const admin = getAdminSupabase();

      // Lazily find or create a container exam for manual wrong-book entries (no SQL schema migration required)
      const containerTitle = `手动录入错题集（${subj}）`;
      let { data: containerExam } = await admin
        .from('exams')
        .select('*')
        .eq('user_id', req.authUser!.id)
        .eq('subject', subj)
        .eq('units', '手动录入')
        .maybeSingle();

      if (!containerExam) {
        const { data: createdExam, error: examErr } = await admin
          .from('exams')
          .insert({
            user_id: req.authUser!.id,
            title: containerTitle,
            subject: subj,
            units: '手动录入',
            mode: '错题回顾',
            difficulty: '强化',
            duration_min: 60,
            knowledge_checklist: [],
            web_sources: [],
          })
          .select()
          .single();

        if (examErr || !createdExam) {
          throw new Error(examErr?.message || '初始化手动错题容器失败');
        }
        containerExam = createdExam;
      }

      const { data: lastQ } = await admin
        .from('questions')
        .select('q_num')
        .eq('exam_id', containerExam.id)
        .order('q_num', { ascending: false })
        .limit(1)
        .maybeSingle();

      const nextQNum = (lastQ?.q_num || 0) + 1;

      const { data: insertedQuestion, error: qErr } = await admin
        .from('questions')
        .insert({
          user_id: req.authUser!.id,
          exam_id: containerExam.id,
          q_num: nextQNum,
          q_type: cleanQType,
          knowledge_point: cleanKnowledge,
          difficulty: '强化',
          score_points: 10,
          stem: cleanStem,
          options_json: null,
          answer: cleanAnswer,
          analysis: cleanAnalysis,
        })
        .select()
        .single();

      if (qErr || !insertedQuestion) {
        throw new Error(qErr?.message || '保存错题题干失败');
      }

      let storedImagePath = '';
      if (imageBase64 && mimeType) {
        const cleanBase64 = imageBase64.replace(/^data:image\/\w+;base64,/, '');
        const ext = mimeType.includes('png') ? 'png' : mimeType.includes('webp') ? 'webp' : 'jpg';
        const filePath = `${req.authUser!.id}/manual-wrong/${Date.now()}_${insertedQuestion.id}.${ext}`;
        const { error: upErr } = await admin.storage
          .from('kaoyan-uploads')
          .upload(filePath, Buffer.from(cleanBase64, 'base64'), {
            contentType: mimeType,
            upsert: false,
          });
        if (!upErr) storedImagePath = filePath;
      }

      const baseInsertPayload = {
        user_id: req.authUser!.id,
        question_id: insertedQuestion.id,
        subject: subj,
        unit_tag: cleanUnit,
        user_image_path: storedImagePath,
        score: 0,
        max_score: 10,
        ai_feedback: aiFeedbackBlock,
        error_reason: cleanReason,
        mastery_status: '待巩固' as const,
      };

      let wrongRow = null;
      const firstInsert = await admin
        .from('wrong_questions')
        .insert({ ...baseInsertPayload, thought_process: cleanThought })
        .select()
        .single();

      if (firstInsert.error && firstInsert.error.message.includes('thought_process')) {
        const retryInsert = await admin
          .from('wrong_questions')
          .insert(baseInsertPayload)
          .select()
          .single();
        if (retryInsert.error || !retryInsert.data) {
          throw new Error(retryInsert.error?.message || '写入错题本失败');
        }
        wrongRow = retryInsert.data;
      } else if (firstInsert.error || !firstInsert.data) {
        throw new Error(firstInsert.error?.message || '写入错题本失败');
      } else {
        wrongRow = firstInsert.data;
      }

      await upsertWeakPoint({
        userId: req.authUser!.id,
        subject: subj,
        subModule: cleanUnit,
        knowledgePoint: cleanKnowledge,
        pitfallNote: diagnosisPitfall,
        deltaMastery: -8,
      });

      res.json({ wrongQuestion: wrongRow, question: insertedQuestion });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '手动录入错题失败' });
    }
  });

  // Bulk Mark Questions from Generated Exam Paper / Grader into Wrong Book (zero-answer required)
  app.post('/api/wrong-questions/bulk-from-exam', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { examId, questionIds, errorReason } = req.body as {
        examId?: string;
        questionIds?: string[];
        errorReason?: string;
      };

      if (!examId || !Array.isArray(questionIds) || questionIds.length === 0) {
        res.status(400).json({ error: '请先勾选至少一道试卷题目。' });
        return;
      }

      const admin = getAdminSupabase();
      const { data: exam, error: examErr } = await admin
        .from('exams')
        .select('*')
        .eq('id', examId)
        .eq('user_id', req.authUser!.id)
        .single();

      if (examErr || !exam) {
        res.status(404).json({ error: '未找到对应试卷或无权操作。' });
        return;
      }

      const { data: questions, error: qErr } = await admin
        .from('questions')
        .select('*')
        .eq('exam_id', exam.id)
        .eq('user_id', req.authUser!.id)
        .in('id', questionIds);

      if (qErr || !questions || questions.length === 0) {
        res.status(404).json({ error: '未找到选中的题目。' });
        return;
      }

      const { data: existingRows } = await admin
        .from('wrong_questions')
        .select('question_id')
        .eq('user_id', req.authUser!.id)
        .in('question_id', questionIds);

      const existingSet = new Set((existingRows || []).map((r) => r.question_id));
      const toInsert = questions.filter((q) => !existingSet.has(q.id));
      const cleanReason = String(errorReason || '纸质作答直接标错').trim().slice(0, 60);

      if (toInsert.length > 0) {
        const rows = toInsert.map((q) => ({
          user_id: req.authUser!.id,
          question_id: q.id,
          subject: exam.subject,
          unit_tag: q.knowledge_point || exam.units || '阶段测验',
          user_image_path: '',
          score: 0,
          max_score: Number(q.score_points) || 10,
          ai_feedback: `【已从试卷《${exam.title}》第 ${q.q_num} 题一键加入（免填答案）】\n考查重点：${q.knowledge_point || exam.units}\n可在错题本卡片中补充你的「解题思路与错误过程」获取 AI 诊断与自动归类。`,
          error_reason: cleanReason,
          mastery_status: '待巩固',
        }));

        const { error: insErr } = await admin.from('wrong_questions').insert(rows);
        if (insErr) {
          throw new Error(`批量写入错题本失败：${insErr.message}`);
        }

        for (const q of toInsert) {
          await upsertWeakPoint({
            userId: req.authUser!.id,
            subject: exam.subject,
            subModule: exam.units || '阶段测验',
            knowledgePoint: q.knowledge_point || '核心考点',
            pitfallNote: `从试卷《${exam.title}》第 ${q.q_num} 题直接标错待巩固（${cleanReason}）`,
            deltaMastery: -8,
          });
        }
      }

      res.json({
        addedCount: toInsert.length,
        skippedCount: questions.length - toInsert.length,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '批量标记错题失败' });
    }
  });

  // ---------------------------------------------------------------------------
  // Custom PWA App Icon Storage & Dynamic Web App Manifest (for PWABuilder / iOS)
  // ---------------------------------------------------------------------------
  app.get('/api/pwa/icon', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.authUser!.id;
      const admin = getAdminSupabase();
      const { data: files } = await admin.storage
        .from('kaoyan-uploads')
        .list(`${userId}/pwa-icons`, { limit: 10 });

      const hasCustomIcon = Array.isArray(files) && files.some((f) => f.name === '192.png');
      const version =
        files?.find((f) => f.name === '192.png')?.updated_at ||
        files?.find((f) => f.name === '192.png')?.created_at ||
        Date.now().toString();
      const vParam = encodeURIComponent(version);

      res.json({
        hasCustomIcon,
        manifestUrl: hasCustomIcon
          ? `/api/pwa/manifest/${userId}.webmanifest?v=${vParam}`
          : '/manifest.webmanifest',
        icons: {
          icon180: hasCustomIcon
            ? `/api/pwa/icon-asset/${userId}/180.png?v=${vParam}`
            : '/apple-touch-icon.png',
          icon192: hasCustomIcon
            ? `/api/pwa/icon-asset/${userId}/192.png?v=${vParam}`
            : '/pwa-192x192.png',
          icon512: hasCustomIcon
            ? `/api/pwa/icon-asset/${userId}/512.png?v=${vParam}`
            : '/pwa-512x512.png',
          maskable512: hasCustomIcon
            ? `/api/pwa/icon-asset/${userId}/maskable-512.png?v=${vParam}`
            : '/pwa-maskable-512x512.png',
        },
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '读取自定义图标失败' });
    }
  });

  app.post('/api/pwa/icon', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { icon180Base64, icon192Base64, icon512Base64, maskable512Base64 } = req.body as {
        icon180Base64?: string;
        icon192Base64?: string;
        icon512Base64?: string;
        maskable512Base64?: string;
      };

      if (!icon180Base64 || !icon192Base64 || !icon512Base64 || !maskable512Base64) {
        res.status(400).json({ error: '缺少完整尺寸的 PNG 图标数据。' });
        return;
      }

      const userId = req.authUser!.id;
      const admin = getAdminSupabase();
      const entries: Array<[string, string]> = [
        ['180.png', icon180Base64],
        ['192.png', icon192Base64],
        ['512.png', icon512Base64],
        ['maskable-512.png', maskable512Base64],
      ];

      await Promise.all(
        entries.map(async ([filename, rawB64]) => {
          const clean = rawB64.replace(/^data:image\/\w+;base64,/, '');
          const { error } = await admin.storage
            .from('kaoyan-uploads')
            .upload(`${userId}/pwa-icons/${filename}`, Buffer.from(clean, 'base64'), {
              contentType: 'image/png',
              upsert: true,
            });
          if (error) {
            throw new Error(`上传图标 ${filename} 失败：${error.message}`);
          }
        })
      );

      const vParam = Date.now().toString();
      res.json({
        hasCustomIcon: true,
        manifestUrl: `/api/pwa/manifest/${userId}.webmanifest?v=${vParam}`,
        icons: {
          icon180: `/api/pwa/icon-asset/${userId}/180.png?v=${vParam}`,
          icon192: `/api/pwa/icon-asset/${userId}/192.png?v=${vParam}`,
          icon512: `/api/pwa/icon-asset/${userId}/512.png?v=${vParam}`,
          maskable512: `/api/pwa/icon-asset/${userId}/maskable-512.png?v=${vParam}`,
        },
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '保存自定义应用图标失败' });
    }
  });

  app.delete('/api/pwa/icon', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.authUser!.id;
      const admin = getAdminSupabase();
      const paths = Array.from(VALID_ICON_FILES).map((name) => `${userId}/pwa-icons/${name}`);
      await admin.storage.from('kaoyan-uploads').remove(paths);
      res.json({
        hasCustomIcon: false,
        manifestUrl: '/manifest.webmanifest',
        icons: {
          icon180: '/apple-touch-icon.png',
          icon192: '/pwa-192x192.png',
          icon512: '/pwa-512x512.png',
          maskable512: '/pwa-maskable-512x512.png',
        },
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '恢复默认图标失败' });
    }
  });

  app.get('/api/pwa/icon-asset/:userId/:filename', async (req, res) => {
    try {
      const { userId, filename } = req.params;
      if (!UUID_REGEX.test(userId) || !VALID_ICON_FILES.has(filename)) {
        res.status(404).end();
        return;
      }
      const admin = getAdminSupabase();
      const { data, error } = await admin.storage
        .from('kaoyan-uploads')
        .download(`${userId}/pwa-icons/${filename}`);

      if (error || !data) {
        const fallbackMap: Record<string, string> = {
          '180.png': 'apple-touch-icon.png',
          '192.png': 'pwa-192x192.png',
          '512.png': 'pwa-512x512.png',
          'maskable-512.png': 'pwa-maskable-512x512.png',
        };
        res.redirect(302, `/${fallbackMap[filename]}`);
        return;
      }

      const buf = Buffer.from(await data.arrayBuffer());
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      res.send(buf);
    } catch {
      res.status(404).end();
    }
  });

  app.get('/api/pwa/manifest/:manifestFile', async (req, res) => {
    try {
      const raw = req.params.manifestFile || '';
      const userId = raw.replace(/\.webmanifest$/i, '');
      const v = typeof req.query.v === 'string' ? `?v=${encodeURIComponent(req.query.v)}` : '';
      let hasCustom = false;

      if (UUID_REGEX.test(userId)) {
        const admin = getAdminSupabase();
        const { data: files } = await admin.storage
          .from('kaoyan-uploads')
          .list(`${userId}/pwa-icons`, { limit: 10 });
        hasCustom = Array.isArray(files) && files.some((f) => f.name === '192.png');
      }

      const icons = hasCustom
        ? [
            {
              src: `/api/pwa/icon-asset/${userId}/192.png${v}`,
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: `/api/pwa/icon-asset/${userId}/512.png${v}`,
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: `/api/pwa/icon-asset/${userId}/maskable-512.png${v}`,
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ]
        : [
            { src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
            { src: '/pwa-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
            {
              src: '/pwa-maskable-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ];

      res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache');
      res.json({
        id: '/',
        name: 'day in and day out · 考研模拟与查漏补缺',
        short_name: 'day in and day out',
        description:
          '面向数学一、英语一与408的智能阶段出卷、批量批改、错题归档与查漏补缺系统。',
        theme_color: '#4F46E5',
        background_color: '#FAF9F6',
        display: 'standalone',
        display_override: ['standalone', 'minimal-ui'],
        orientation: 'any',
        start_url: '/',
        scope: '/',
        icons,
      });
    } catch {
      res.status(500).json({ error: '生成 Manifest 失败' });
    }
  });

  // ---------------------------------------------------------------------------
  // Tab 4: External Problem Dissection & Weak Points Memory Dashboard
  // ---------------------------------------------------------------------------
  app.get('/api/weak-points', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const admin = getAdminSupabase();
      const subject = typeof req.query.subject === 'string' ? req.query.subject : '';
      let query = admin
        .from('weak_points')
        .select('*')
        .eq('user_id', req.authUser!.id)
        .order('mastery_score', { ascending: true })
        .order('hit_count', { ascending: false });

      if (VALID_SUBJECTS.has(subject)) {
        query = query.eq('subject', subject);
      }

      const { data, error } = await query;
      if (error) throw new Error(error.message);
      res.json({ weakPoints: data || [] });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '读取薄弱点画像失败' });
    }
  });

  app.post('/api/advisor/analyze-problem', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { subject, problemText, imageBase64, mimeType, providerChoice } = req.body as {
        subject?: string;
        problemText?: string;
        imageBase64?: string;
        mimeType?: string;
        providerChoice?: unknown;
      };

      if (!subject || !VALID_SUBJECTS.has(subject)) {
        res.status(400).json({ error: '请选择有效科目。' });
        return;
      }

      const cleanBase64 = imageBase64
        ? imageBase64.replace(/^data:image\/\w+;base64,/, '')
        : undefined;

      const result = await analyzeExternalProblemWorkflow({
        userId: req.authUser!.id,
        subject: subject as '数学一' | '英语一' | '408',
        problemText,
        imageBase64: cleanBase64,
        mimeType,
        providerChoice: sanitizeProvider(providerChoice),
      });

      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '难题联合剖析失败' });
    }
  });

  app.post('/api/audio/transcribe', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { audioBase64, mimeType, subjectHint } = req.body as {
        audioBase64?: string;
        mimeType?: string;
        subjectHint?: string;
      };

      const rawBase64 = typeof audioBase64 === 'string' ? audioBase64.trim() : '';
      const cleanBase64 = rawBase64.replace(/^data:audio\/[^;]+;base64,/i, '').trim();
      if (!cleanBase64) {
        res.status(400).json({ error: '缺少有效音频数据。' });
        return;
      }
      if (cleanBase64.length > 12 * 1024 * 1024) {
        res.status(413).json({ error: '单次语音片段过长，请分段控制在 90 秒以内后重试。' });
        return;
      }

      const result = await transcribeAudioWithGemini({
        base64Audio: cleanBase64,
        mimeType: typeof mimeType === 'string' ? mimeType : 'audio/webm',
        subjectHint: typeof subjectHint === 'string' && VALID_SUBJECTS.has(subjectHint) ? subjectHint : undefined,
      });

      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '语音转写失败';
      const status = msg.includes('GEMINI_API_KEY') ? 400 : 500;
      res.status(status).json({ error: msg });
    }
  });

  interface TargetedReviewJobState {
    id: string;
    userId: string;
    status: 'running' | 'done' | 'error';
    stepIndex: number;
    stageLabel: string;
    pct: number;
    result?: Awaited<ReturnType<typeof generateTargetedReviewWorkflow>>;
    errorMessage?: string;
    createdAt: number;
    updatedAt: number;
  }

  const reviewJobStore = new Map<string, TargetedReviewJobState>();

  function pruneOldReviewJobs() {
    const cutoff = Date.now() - 60 * 60 * 1000;
    for (const [id, job] of reviewJobStore.entries()) {
      if (job.updatedAt < cutoff) {
        reviewJobStore.delete(id);
      }
    }
  }

  app.post('/api/advisor/targeted-review-async', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      pruneOldReviewJobs();
      const { subject, weakPointIds, providerChoice } = req.body as {
        subject?: string;
        weakPointIds?: string[];
        providerChoice?: unknown;
      };

      if (!subject || !VALID_SUBJECTS.has(subject)) {
        res.status(400).json({ error: '请选择有效科目。' });
        return;
      }
      if (!Array.isArray(weakPointIds) || weakPointIds.length === 0) {
        res.status(400).json({ error: '请先勾选至少一个薄弱知识点。' });
        return;
      }

      const jobId = crypto.randomUUID();
      const now = Date.now();
      const job: TargetedReviewJobState = {
        id: jobId,
        userId: req.authUser!.id,
        status: 'running',
        stepIndex: 0,
        stageLabel: '读取薄弱知识点与历史避坑笔记...',
        pct: 12,
        createdAt: now,
        updatedAt: now,
      };
      reviewJobStore.set(jobId, job);

      const cleanWeakIds = weakPointIds.map((id) => String(id));
      const cleanProvider = sanitizeProvider(providerChoice);

      setImmediate(async () => {
        try {
          const result = await generateTargetedReviewWorkflow({
            userId: req.authUser!.id,
            subject: subject as '数学一' | '英语一' | '408',
            weakPointIds: cleanWeakIds,
            providerChoice: cleanProvider,
            onProgress: (info) => {
              job.stepIndex = info.stepIndex;
              job.stageLabel = info.stageLabel;
              job.pct = info.pct;
              job.updatedAt = Date.now();
            },
          });
          job.status = 'done';
          job.stepIndex = 3;
          job.stageLabel = '串讲与微测验生成完成';
          job.pct = 100;
          job.result = result;
          job.updatedAt = Date.now();
        } catch (err) {
          job.status = 'error';
          job.errorMessage = err instanceof Error ? err.message : '生成串讲与微测验失败';
          job.updatedAt = Date.now();
        }
      });

      res.status(202).json({
        jobId: job.id,
        status: job.status,
        stepIndex: job.stepIndex,
        stageLabel: job.stageLabel,
        pct: job.pct,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '启动串讲生成任务失败' });
    }
  });

  app.get('/api/advisor/review-jobs/:id', requireAuth, (req: AuthenticatedRequest, res) => {
    const job = reviewJobStore.get(req.params.id);
    if (!job || job.userId !== req.authUser!.id) {
      res.status(404).json({
        error: '服务端刚才发生重启或任务已过期，串讲生成已中断，请点击重试。',
        restarted: true,
      });
      return;
    }

    if (job.status === 'done' && job.result) {
      res.json({
        jobId: job.id,
        status: job.status,
        stepIndex: job.stepIndex,
        stageLabel: job.stageLabel,
        pct: job.pct,
        result: job.result,
      });
      return;
    }

    if (job.status === 'error') {
      res.json({
        jobId: job.id,
        status: job.status,
        stepIndex: job.stepIndex,
        stageLabel: job.stageLabel,
        pct: job.pct,
        errorMessage: job.errorMessage || '生成串讲与微测验失败',
      });
      return;
    }

    res.json({
      jobId: job.id,
      status: job.status,
      stepIndex: job.stepIndex,
      stageLabel: job.stageLabel,
      pct: job.pct,
    });
  });

  app.post('/api/advisor/targeted-review', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { subject, weakPointIds, providerChoice } = req.body as {
        subject?: string;
        weakPointIds?: string[];
        providerChoice?: unknown;
      };

      if (!subject || !VALID_SUBJECTS.has(subject)) {
        res.status(400).json({ error: '请选择有效科目。' });
        return;
      }
      if (!Array.isArray(weakPointIds) || weakPointIds.length === 0) {
        res.status(400).json({ error: '请先勾选至少一个薄弱知识点。' });
        return;
      }

      const result = await generateTargetedReviewWorkflow({
        userId: req.authUser!.id,
        subject: subject as '数学一' | '英语一' | '408',
        weakPointIds,
        providerChoice: sanitizeProvider(providerChoice),
      });

      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '生成串讲与微测验失败' });
    }
  });

  app.post('/api/weak-points/pass-verification', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { weakPointIds } = req.body as { weakPointIds?: string[] };
      if (!Array.isArray(weakPointIds) || weakPointIds.length === 0) {
        res.status(400).json({ error: '缺少薄弱点 ID。' });
        return;
      }

      const admin = getAdminSupabase();
      const { data: rows } = await admin
        .from('weak_points')
        .select('*')
        .eq('user_id', req.authUser!.id)
        .in('id', weakPointIds);

      const updatedList = [];
      for (const row of rows || []) {
        const nextScore = Math.min(100, (row.mastery_score || 30) + 25);
        const { data: updated } = await admin
          .from('weak_points')
          .update({
            mastery_score: nextScore,
            last_reviewed_at: new Date().toISOString(),
          })
          .eq('id', row.id)
          .eq('user_id', req.authUser!.id)
          .select()
          .single();
        if (updated) updatedList.push(updated);
      }

      res.json({ updated: updatedList });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '更新验收掌握度失败' });
    }
  });

  // JSON error handler for Express payload errors
  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      const message = err instanceof Error ? err.message : '服务器处理请求时发生异常';
      res.status(500).json({ error: message });
    }
  );

  const httpServer = http.createServer(app);
  // Prevent Node's default 5s keepAliveTimeout from racing with Render/Cloudflare 60s+ proxy timeouts
  httpServer.keepAliveTimeout = 65000;
  httpServer.headersTimeout = 66000;
  httpServer.requestTimeout = 300000;

  // ---------------------------------------------------------------------------
  // Vite Middleware (Dev) or Static Assets (Prod)
  // ---------------------------------------------------------------------------
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        ws: { server: httpServer },
        hmr: process.env.DISABLE_HMR === 'true' ? false : { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Kaoyan Exam Studio running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
