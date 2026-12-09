import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import express from 'express';
import multer from 'multer';
import { createServer as createViteServer } from 'vite';
import {
  getAdminSupabase,
  getSupabaseConfig,
  requireAuth,
  AuthenticatedRequest,
} from './server/supabase.ts';
import { getLlmCapabilities, ProviderChoice } from './server/llm.ts';
import { parseUploadedDocument, chunkDocument } from './server/rag.ts';
import { generateExamWorkflow } from './server/examAgent.ts';
import { gradeAnswerWorkflow } from './server/gradingAgent.ts';
import {
  analyzeExternalProblemWorkflow,
  generateTargetedReviewWorkflow,
} from './server/advisorAgent.ts';

const PORT = 3000;
const VALID_SUBJECTS = new Set(['数学一', '英语一', '408']);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 28 * 1024 * 1024, // 28 MB cap
  },
});

function sanitizeProvider(val: unknown): ProviderChoice {
  if (val === 'gemini' || val === 'openai_compatible') return val;
  return 'auto';
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '15mb' }));

  // ---------------------------------------------------------------------------
  // Public Config, Schema & Health Endpoints (Zero secrets exposed)
  // ---------------------------------------------------------------------------
  app.get('/api/public-config', async (_req, res) => {
    const sb = getSupabaseConfig();
    const llm = getLlmCapabilities();
    let schemaReady = false;
    let schemaCheckError = '';

    if (sb.configured) {
      try {
        const admin = getAdminSupabase();
        const { error } = await admin.from('exams').select('id').limit(1);
        if (!error) {
          schemaReady = true;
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

  app.post(
    '/api/materials/upload',
    requireAuth,
    upload.single('file'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const file = req.file;
        const subject = String(req.body.subject || '').trim();
        const unitTag = String(req.body.unitTag || '通用章节').trim() || '通用章节';

        if (!file) {
          res.status(400).json({ error: '请选择要上传的教辅文件。' });
          return;
        }
        if (!VALID_SUBJECTS.has(subject)) {
          res.status(400).json({ error: '科目必须为 数学一、英语一 或 408。' });
          return;
        }

        // Decode original filename cleanly (handles UTF-8 Chinese filenames in multipart headers)
        const originalName = Buffer.from(file.originalname, 'latin1').toString('utf8');
        const safeFilename = /[\u4e00-\u9fa5]/.test(file.originalname)
          ? file.originalname
          : originalName;

        const parsed = await parseUploadedDocument(file.buffer, safeFilename, file.mimetype);
        if (!parsed.text || parsed.text.length < 20) {
          res.status(400).json({ error: '未能从文件中提取到有效文字内容，请检查文件是否为空或加密。' });
          return;
        }

        const chunks = chunkDocument(parsed.text);
        if (chunks.length === 0) {
          res.status(400).json({ error: '文件内容为空或无法切分有效段落。' });
          return;
        }
        const admin = getAdminSupabase();

        const { data: materialRow, error: matErr } = await admin
          .from('materials')
          .insert({
            user_id: req.authUser!.id,
            filename: safeFilename.replace(/\u0000/g, ''),
            subject,
            unit_tag: unitTag.replace(/\u0000/g, ''),
            file_type: parsed.fileType,
            chunk_count: chunks.length,
            summary: parsed.text.slice(0, 180).replace(/\s+/g, ' ').replace(/\u0000/g, ''),
          })
          .select()
          .single();

        if (matErr || !materialRow) {
          throw new Error(matErr?.message || '教辅元数据入库失败');
        }

        const chunkRecords = chunks.map((c) => ({
          user_id: req.authUser!.id,
          material_id: materialRow.id,
          subject,
          unit_tag: unitTag.replace(/\u0000/g, ''),
          filename: safeFilename.replace(/\u0000/g, ''),
          chunk_index: c.index,
          content: c.content,
          keywords: c.keywords,
        }));

        // Insert in batches of 100 to prevent PostgREST payload size failures on large PDFs
        for (let i = 0; i < chunkRecords.length; i += 100) {
          const batch = chunkRecords.slice(i, i + 100);
          const { error: chunkErr } = await admin.from('material_chunks').insert(batch);
          if (chunkErr) {
            await admin.from('materials').delete().eq('id', materialRow.id);
            throw new Error(`切片入库失败：${chunkErr.message}`);
          }
        }

        res.json({
          material: materialRow,
          usedVisionOcr: parsed.usedVisionOcr,
        });
      } catch (err) {
        console.error('[upload error]', err);
        res.status(500).json({ error: err instanceof Error ? err.message : '教辅解析入库失败' });
      }
    }
  );

  // Client-extracted chunked text ingestion (supports 150MB+ PDFs/DOCX bypassing HTTP payload limits)
  app.post('/api/materials/ingest-init', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { filename, subject, unitTag, fileType, summary } = req.body as {
        filename?: string;
        subject?: string;
        unitTag?: string;
        fileType?: string;
        summary?: string;
      };

      const subj = String(subject || '').trim();
      if (!VALID_SUBJECTS.has(subj)) {
        res.status(400).json({ error: '科目必须为 数学一、英语一 或 408。' });
        return;
      }
      const cleanName = String(filename || '').replace(/\u0000/g, '').trim();
      if (!cleanName) {
        res.status(400).json({ error: '缺少文件名。' });
        return;
      }

      const admin = getAdminSupabase();
      const { data: materialRow, error: matErr } = await admin
        .from('materials')
        .insert({
          user_id: req.authUser!.id,
          filename: cleanName,
          subject: subj,
          unit_tag: String(unitTag || '通用章节').replace(/\u0000/g, '').trim() || '通用章节',
          file_type: String(fileType || 'pdf').slice(0, 24),
          chunk_count: 0,
          summary: String(summary || '').replace(/\s+/g, ' ').replace(/\u0000/g, '').slice(0, 180),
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
      const { materialId, textSegment, startIndex } = req.body as {
        materialId?: string;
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

      const chunks = chunkDocument(textSegment);
      if (chunks.length === 0) {
        res.json({ insertedCount: 0, nextIndex: Number(startIndex) || 0 });
        return;
      }

      const baseIdx = Math.max(0, Number(startIndex) || 0);
      const chunkRecords = chunks.map((c) => ({
        user_id: req.authUser!.id,
        material_id: materialRow.id,
        subject: materialRow.subject,
        unit_tag: materialRow.unit_tag,
        filename: materialRow.filename,
        chunk_index: baseIdx + c.index,
        content: c.content,
        keywords: c.keywords,
      }));

      for (let i = 0; i < chunkRecords.length; i += 100) {
        const batch = chunkRecords.slice(i, i + 100);
        const { error: chunkErr } = await admin.from('material_chunks').insert(batch);
        if (chunkErr) {
          throw new Error(`切片入库失败：${chunkErr.message}`);
        }
      }

      const nextCount = (materialRow.chunk_count || 0) + chunks.length;
      await admin
        .from('materials')
        .update({ chunk_count: nextCount })
        .eq('id', materialRow.id)
        .eq('user_id', req.authUser!.id);

      res.json({
        insertedCount: chunks.length,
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

      if (!materialRow.chunk_count || materialRow.chunk_count <= 0) {
        await admin.from('materials').delete().eq('id', materialRow.id);
        res.status(400).json({ error: '未能从文件中提取到有效切片内容。' });
        return;
      }

      res.json({ material: materialRow });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '完成入库失败' });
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

  app.post('/api/exams/generate', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const {
        subject,
        units,
        materialIds,
        durationMin,
        difficulty,
        questionCount,
        useWeb,
        mode,
        providerChoice,
      } = req.body as Record<string, unknown>;

      const subj = String(subject || '');
      if (!VALID_SUBJECTS.has(subj)) {
        res.status(400).json({ error: '请选择有效科目：数学一、英语一或 408。' });
        return;
      }
      const cleanUnits = String(units || '').trim();
      if (!cleanUnits) {
        res.status(400).json({ error: '请填写考查单元或章节范围。' });
        return;
      }

      const result = await generateExamWorkflow({
        userId: req.authUser!.id,
        subject: subj as '数学一' | '英语一' | '408',
        units: cleanUnits,
        materialIds: Array.isArray(materialIds) ? materialIds.map(String) : undefined,
        durationMin: Math.max(15, Math.min(240, Number(durationMin) || 90)),
        difficulty:
          difficulty === '基础' || difficulty === '真题' ? difficulty : '强化',
        questionCount: Math.max(2, Math.min(15, Number(questionCount) || 6)),
        useWeb: Boolean(useWeb),
        mode:
          mode === '错题重练' || mode === '查漏验收' ? mode : '单元测验',
        providerChoice: sanitizeProvider(providerChoice),
      });

      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '智能出卷失败' });
    }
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
      const status = String(req.body.mastery_status || '');
      if (status !== '待巩固' && status !== '已重练' && status !== '已掌握') {
        res.status(400).json({ error: '无效的掌握状态。' });
        return;
      }

      const admin = getAdminSupabase();
      const { data, error } = await admin
        .from('wrong_questions')
        .update({ mastery_status: status })
        .eq('id', req.params.id)
        .eq('user_id', req.authUser!.id)
        .select()
        .single();

      if (error) throw new Error(error.message);
      res.json({ wrongQuestion: data });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '更新状态失败' });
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

      const admin = getAdminSupabase();
      const { data: rows, error } = await admin
        .from('wrong_questions')
        .select('*, questions(knowledge_point, stem, q_type)')
        .eq('user_id', req.authUser!.id)
        .in('id', wrongQuestionIds);

      if (error || !rows || rows.length === 0) {
        res.status(404).json({ error: '未找到选中的错题记录。' });
        return;
      }

      const targetSubject = rows[0].subject as '数学一' | '英语一' | '408';
      const points = Array.from(
        new Set(
          rows.map((r) => (r.questions as { knowledge_point?: string } | null)?.knowledge_point || r.unit_tag || '高频错题')
        )
      ).join('、');

      const extraGuidance = rows
        .map(
          (r, i) =>
            `错题 ${i + 1}（考点：${(r.questions as { knowledge_point?: string } | null)?.knowledge_point || ''}，错因：${r.error_reason}）：\n原题：${((r.questions as { stem?: string } | null)?.stem || '').slice(0, 260)}`
        )
        .join('\n\n');

      const generated = await generateExamWorkflow({
        userId: req.authUser!.id,
        subject: targetSubject,
        units: points,
        durationMin: Math.max(30, rows.length * 15),
        difficulty: '强化',
        questionCount: Math.min(10, Math.max(3, rows.length * 2)),
        useWeb: true,
        mode: '错题重练',
        providerChoice: sanitizeProvider(providerChoice),
        extraGuidance: `请针对以下学生历史错题与易错根因，设计“同源考点变式题”，改变题设条件或设问角度以检验是否真正掌握：\n${extraGuidance}`,
      });

      // Mark selected wrong questions as 已重练
      await admin
        .from('wrong_questions')
        .update({ mastery_status: '已重练' })
        .eq('user_id', req.authUser!.id)
        .in('id', wrongQuestionIds);

      res.json(generated);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '生成变式重练卷失败' });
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

  // JSON error handler for Multer / Express payload errors
  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          res.status(413).json({
            error: '上传文件超过 28MB 限制，请拆分为单章 PDF 或提取文字后上传。',
          });
          return;
        }
        res.status(400).json({ error: `文件上传异常：${err.message}` });
        return;
      }
      const message = err instanceof Error ? err.message : '服务器处理请求时发生异常';
      res.status(500).json({ error: message });
    }
  );

  // ---------------------------------------------------------------------------
  // Vite Middleware (Dev) or Static Assets (Prod)
  // ---------------------------------------------------------------------------
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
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

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Kaoyan Exam Studio running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
