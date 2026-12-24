import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Bot,
  Loader2,
  Send,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { MathText } from './MathText';

// 追问上下文类型，与后端 /api/tutor/ask 保持一致
export type TutorContextType = 'question' | 'wrong' | 'review' | 'essay' | 'advisor';

export interface QuestionTutorDrawerProps {
  token: string;
  open: boolean;
  onClose: () => void;
  contextType: TutorContextType;
  contextId?: string;
  contextTitle?: string;
  contextText?: string;
}

interface TutorChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  usedProvider?: string;
}

// 快捷追问模板
const QUICK_FOLLOW_UP_CHIPS = [
  '换一种更通俗的方法讲',
  '这一步为什么能这么推？',
  '给我出 1 道同类小练',
] as const;

const CONTEXT_TYPE_LABELS: Record<TutorContextType, string> = {
  question: '随题批改追问',
  wrong: '错题深度追问',
  review: '复习考点追问',
  essay: '作文批改追问',
  advisor: '难题剖析追问',
};

const MAX_CONTEXT_TEXT_CHARS = 4000;

export const QuestionTutorDrawer: React.FC<QuestionTutorDrawerProps> = ({
  token,
  open,
  onClose,
  contextType,
  contextId,
  contextTitle,
  contextText,
}) => {
  const [messages, setMessages] = useState<TutorChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  // 请求序号用于屏蔽切换上下文或清空对话后返回的过期响应
  const requestSeqRef = useRef(0);

  // 组合当前题目上下文标识：切换题目/剖析内容时自动重置会话，同一题关闭后重开保留对话
  const contextKey = useMemo(() => {
    const idPart = (contextId || '').trim();
    const textPart = (contextText || '').trim().slice(0, 200);
    const titlePart = (contextTitle || '').trim();
    return `${contextType}::${idPart}::${titlePart}::${textPart}`;
  }, [contextType, contextId, contextTitle, contextText]);

  const prevContextKeyRef = useRef<string>(contextKey);

  useEffect(() => {
    if (prevContextKeyRef.current !== contextKey) {
      prevContextKeyRef.current = contextKey;
      requestSeqRef.current += 1;
      setMessages([]);
      setInput('');
      setError('');
      setSending(false);
    }
  }, [contextKey]);

  // 抽屉打开时自动滚动到底部，并监听 ESC 关闭
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    const timer = window.setTimeout(() => {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }, 60);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.clearTimeout(timer);
    };
  }, [open, onClose]);

  // 新消息或加载状态变化时滚动至最新消息
  useEffect(() => {
    if (!open) return;
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages, sending, open]);

  if (!open) return null;

  const handleClearChat = () => {
    requestSeqRef.current += 1;
    setMessages([]);
    setError('');
    setSending(false);
  };

  const handleSendMessage = async (rawQuestion?: string) => {
    const question = (rawQuestion ?? input).trim();
    if (!question || sending) return;

    const prevMessages = messages;
    const userMsg: TutorChatMessage = {
      id: `user-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      role: 'user',
      content: question,
    };
    const nextMessages = [...prevMessages, userMsg];

    setMessages(nextMessages);
    if (rawQuestion === undefined) {
      setInput('');
    }
    setError('');
    setSending(true);

    const currentSeq = ++requestSeqRef.current;

    try {
      const payload: {
        contextType: TutorContextType;
        contextId?: string;
        contextText?: string;
        messages: Array<{ role: 'user' | 'assistant'; content: string }>;
      } = {
        contextType,
        messages: nextMessages.map((m) => ({
          role: m.role,
          content: m.content,
        })),
      };

      const cleanId = (contextId || '').trim();
      if (cleanId) {
        payload.contextId = cleanId;
      }

      const cleanText = (contextText || '').trim();
      if (cleanText) {
        payload.contextText = cleanText.slice(0, MAX_CONTEXT_TEXT_CHARS);
      }

      const res = await apiFetch<{ reply: string; usedProvider?: string }>(
        '/api/tutor/ask',
        token,
        {
          method: 'POST',
          body: JSON.stringify(payload),
        }
      );

      // 若期间切换了题目或清空了对话，丢弃过期结果
      if (requestSeqRef.current !== currentSeq) return;

      const replyText = (res.reply || '').trim();
      if (!replyText) {
        throw new Error('AI 助教未返回有效回复，请重试。');
      }

      setMessages((curr) => [
        ...curr,
        {
          id: `assistant-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          role: 'assistant',
          content: replyText,
          usedProvider: res.usedProvider,
        },
      ]);
    } catch (err) {
      if (requestSeqRef.current !== currentSeq) return;
      // 请求失败时回退乐观插入的消息，避免产生重复用户消息
      setMessages(prevMessages);
      if (rawQuestion === undefined) {
        setInput((curr) => (curr.trim() ? curr : question));
      }
      setError(err instanceof Error ? err.message : '追问 AI 助教失败，请稍后重试。');
    } finally {
      if (requestSeqRef.current === currentSeq) {
        setSending(false);
        textareaRef.current?.focus();
      }
    }
  };

  const handleTextareaKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void handleSendMessage();
    }
  };

  const displayTitle = (contextTitle || '').trim() || 'AI 助教随题追问';

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-xs flex items-end sm:items-stretch sm:justify-end"
      role="dialog"
      aria-modal="true"
      aria-label={displayTitle}
      onClick={onClose}
    >
      <div
        className="academic-card w-full h-[85vh] sm:h-full sm:w-[460px] md:w-[520px] max-w-full rounded-t-2xl sm:rounded-none sm:rounded-l-2xl flex flex-col overflow-hidden shadow-2xl border-t sm:border-t-0 sm:border-l border-[var(--border-subtle)]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 顶部栏：上下文标题 + 清空对话 + 关闭按钮 */}
        <div className="px-4 sm:px-5 py-3.5 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-[var(--accent-soft)] text-[var(--accent-text)] flex items-center justify-center shrink-0">
              <Bot className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-semibold text-[var(--text-primary)] truncate">
                {displayTitle}
              </h3>
              <p className="text-[11px] text-[var(--text-muted)] truncate">
                {CONTEXT_TYPE_LABELS[contextType]} · 紧扣当前题目上下文多轮答疑
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {messages.length > 0 && (
              <button
                type="button"
                onClick={handleClearChat}
                disabled={sending}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--border-subtle)] text-[11px] font-medium text-[var(--text-secondary)] hover:text-red-600 dark:hover:text-red-400 hover:bg-[var(--bg-hover)] disabled:opacity-50 transition-colors"
              >
                <Trash2 className="w-3 h-3" />
                清空对话
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭追问抽屉"
              className="min-h-[34px] min-w-[34px] inline-flex items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* 中部聊天消息流 */}
        <div className="flex-1 overflow-y-auto px-4 sm:px-5 py-4 space-y-4 bg-[var(--bg-canvas)]/40">
          {messages.length === 0 ? (
            <div className="py-8 px-3 text-center space-y-4">
              <div className="w-11 h-11 rounded-2xl bg-[var(--accent-soft)] text-[var(--accent-text)] mx-auto flex items-center justify-center">
                <Sparkles className="w-5 h-5" />
              </div>
              <div className="space-y-1.5 max-w-xs mx-auto">
                <p className="text-sm font-semibold text-[var(--text-primary)]">
                  有哪一步没看懂？直接向 AI 助教追问
                </p>
                <p className="text-xs text-[var(--text-muted)] leading-relaxed">
                  助教已同步当前题干、解析与诊断上下文，你可以点下方快捷提问，或直接输入你的具体卡壳点。
                </p>
              </div>
            </div>
          ) : (
            messages.map((msg) =>
              msg.role === 'user' ? (
                <div key={msg.id} className="flex justify-end">
                  <div className="max-w-[85%] rounded-2xl rounded-br-md px-3.5 py-2.5 bg-[var(--accent)] text-white text-sm leading-relaxed whitespace-pre-wrap break-words shadow-xs">
                    {msg.content}
                  </div>
                </div>
              ) : (
                <div key={msg.id} className="flex justify-start">
                  <div className="max-w-[92%] rounded-2xl rounded-bl-md px-4 py-3 academic-subtle space-y-1.5 shadow-xs">
                    <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
                      <span className="font-semibold text-[var(--accent-text)] flex items-center gap-1">
                        <Bot className="w-3 h-3" />
                        AI 助教
                      </span>
                      {msg.usedProvider && <span>{msg.usedProvider}</span>}
                    </div>
                    <MathText content={msg.content} className="text-sm" />
                  </div>
                </div>
              )
            )
          )}

          {sending && (
            <div className="flex justify-start">
              <div className="rounded-2xl rounded-bl-md px-4 py-3 academic-subtle inline-flex items-center gap-2 text-xs text-[var(--text-secondary)]">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent-text)] shrink-0" />
                <span>AI 助教正在结合本题推导解答...</span>
              </div>
            </div>
          )}

          <div ref={messagesEndRef} />
        </div>

        {/* 底部快捷追问 chips + 错误提示 + 输入区 */}
        <div className="px-4 sm:px-5 pt-3 pb-[calc(0.875rem+env(safe-area-inset-bottom))] border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] space-y-2.5 shrink-0">
          <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
            {QUICK_FOLLOW_UP_CHIPS.map((chip) => (
              <button
                key={chip}
                type="button"
                disabled={sending}
                onClick={() => void handleSendMessage(chip)}
                className="px-2.5 py-1.5 rounded-xl border border-[var(--accent)]/30 bg-[var(--accent-soft)]/70 hover:bg-[var(--accent-soft)] text-[11px] font-medium text-[var(--accent-text)] whitespace-nowrap disabled:opacity-50 transition-colors"
              >
                {chip}
              </button>
            ))}
          </div>

          {error && (
            <div className="p-2.5 rounded-xl bg-red-500/10 border border-red-500/25 text-xs text-red-600 dark:text-red-400 flex items-start justify-between gap-2">
              <div className="flex items-start gap-1.5 min-w-0">
                <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span className="leading-relaxed">{error}</span>
              </div>
              <button
                type="button"
                onClick={() => setError('')}
                aria-label="关闭错误提示"
                className="shrink-0 hover:opacity-75"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          <div className="flex items-end gap-2">
            <textarea
              ref={textareaRef}
              rows={2}
              value={input}
              disabled={sending}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleTextareaKeyDown}
              placeholder="输入你的追问（Enter 发送，Shift+Enter 换行）..."
              className="flex-1 px-3.5 py-2.5 text-sm academic-input rounded-xl resize-none leading-relaxed max-h-32"
            />
            <button
              type="button"
              disabled={sending || !input.trim()}
              onClick={() => void handleSendMessage()}
              aria-label="发送追问"
              className="min-h-[44px] px-4 py-2.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 text-white text-xs font-medium inline-flex items-center justify-center gap-1.5 shrink-0 transition-colors shadow-xs"
            >
              {sending ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Send className="w-4 h-4" />
              )}
              <span>发送</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
