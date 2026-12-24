import React, { useState } from 'react';
import { SupabaseClient } from '@supabase/supabase-js';
import {
  BookmarkCheck,
  Check,
  Copy,
  Database,
  KeyRound,
  Loader2,
  Moon,
  RefreshCw,
  Sun,
  UserCheck,
} from 'lucide-react';
import { PublicConfig } from '../types';
import { ThemeMode } from '../lib/theme';

interface AuthGateProps {
  config: PublicConfig;
  supabase: SupabaseClient | null;
  theme: ThemeMode;
  onThemeChange: (mode: ThemeMode) => void;
  onRefreshConfig: () => Promise<void>;
}

const THEME_OPTIONS: Array<{
  id: ThemeMode;
  label: string;
  Icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'light', label: '浅色', Icon: Sun },
  { id: 'sepia', label: '米黄', Icon: BookmarkCheck },
  { id: 'dark', label: '深色', Icon: Moon },
];

export const AuthGate: React.FC<AuthGateProps> = ({
  config,
  supabase,
  theme,
  onThemeChange,
  onRefreshConfig,
}) => {
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [sqlPreview, setSqlPreview] = useState('');
  const [copiedSql, setCopiedSql] = useState(false);

  const loadAndCopySql = async () => {
    try {
      let sql = sqlPreview;
      if (!sql) {
        const resp = await fetch('/api/schema-sql');
        sql = await resp.text();
        setSqlPreview(sql);
      }
      await navigator.clipboard.writeText(sql);
      setCopiedSql(true);
      setTimeout(() => setCopiedSql(false), 2000);
    } catch {
      setError('无法复制 SQL，请手动下载项目中的 supabase_schema.sql。');
    }
  };

  const handleRecheck = async () => {
    setChecking(true);
    setError('');
    try {
      await onRefreshConfig();
    } finally {
      setChecking(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supabase) return;
    setLoading(true);
    setError('');
    setNotice('');

    try {
      if (mode === 'login') {
        const { error: signInErr } = await supabase.auth.signInWithPassword({
          email: email.trim(),
          password,
        });
        if (signInErr) throw signInErr;
      } else {
        const { data, error: signUpErr } = await supabase.auth.signUp({
          email: email.trim(),
          password,
        });
        if (signUpErr) throw signUpErr;
        if (!data.session) {
          setNotice('注册请求已提交！若开启了邮箱验证，请先去邮箱点击确认链接后再登录。');
          setMode('login');
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '认证失败，请检查邮箱与密码');
    } finally {
      setLoading(false);
    }
  };

  const needsSetup = !config.supabaseConfigured || !config.schemaReady;

  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)] flex flex-col justify-center py-10 px-4 sm:px-6 relative">
      <div className="fixed top-[calc(1rem+env(safe-area-inset-top))] right-4 z-20">
        <div
          className="flex items-center gap-0.5 p-0.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] shadow-xs"
          role="group"
          aria-label="界面主题切换"
        >
          {THEME_OPTIONS.map(({ id, label, Icon }) => {
            const active = theme === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => onThemeChange(id)}
                className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-[var(--bg-subtle)] text-[var(--text-primary)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{label}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="max-w-3xl w-full mx-auto space-y-7">
        <div className="text-center space-y-2.5">
          <h1 className="text-3xl font-bold tracking-tight text-[var(--text-primary)]">
            Stepwise
          </h1>
          <p className="text-sm text-[var(--text-secondary)] max-w-xl mx-auto leading-relaxed">
            面向多专业考研（数一/数二/数三 · 英一/英二 · 408/自命题专业课）的模拟出卷、批改与查漏补缺工作台
          </p>
        </div>

        {needsSetup ? (
          <div className="academic-card rounded-2xl p-6 sm:p-8 space-y-6">
            <div className="flex items-start justify-between gap-4 border-b border-[var(--border-subtle)] pb-4">
              <div className="space-y-1">
                <h2 className="text-lg font-semibold text-[var(--text-primary)] flex items-center gap-2">
                  <Database className="w-5 h-5 text-[var(--accent)]" />
                  首次使用 · 云端环境初始化检查
                </h2>
                <p className="text-xs text-[var(--text-muted)]">
                  请按以下两步完成 Supabase 连接与建表，完成后即可多账号隔离并支持手机与电脑实时同步
                </p>
              </div>
              <button
                type="button"
                onClick={handleRecheck}
                disabled={checking}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] whitespace-nowrap shrink-0"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${checking ? 'animate-spin' : ''}`} />
                重新检测
              </button>
            </div>

            <div className="space-y-4">
              <div className="p-4 rounded-xl academic-subtle space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-semibold text-[var(--text-primary)]">
                    步骤 1：完成服务端环境变量配置
                  </span>
                  <span
                    className={`text-xs font-medium ${
                      config.supabaseConfigured ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'
                    }`}
                  >
                    {config.supabaseConfigured ? '已检测到环境变量' : '待配置'}
                  </span>
                </div>
                <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                  在部署平台或本地的 <strong>服务端环境变量配置</strong> 中添加以下变量并重启服务：
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 font-mono text-xs text-[var(--text-primary)]">
                  <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2">
                    SUPABASE_URL
                  </div>
                  <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2">
                    SUPABASE_ANON_KEY
                  </div>
                  <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2">
                    SUPABASE_SERVICE_ROLE_KEY
                  </div>
                  <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg px-3 py-2">
                    LLM_API_KEY
                  </div>
                </div>
              </div>

              <div className="p-4 rounded-xl academic-subtle space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-[var(--text-primary)]">
                    步骤 2：在 Supabase SQL Editor 执行建表与 RLS 隔离脚本
                  </span>
                  <span
                    className={`text-xs font-medium whitespace-nowrap ${
                      config.schemaReady ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'
                    }`}
                  >
                    {config.schemaReady ? '数据表已就绪' : '待执行 SQL'}
                  </span>
                </div>
                <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                  登录 Supabase 后台进入 <strong>SQL Editor → New query</strong>，点击下方按钮复制完整脚本并点击 <strong>Run</strong>：
                </p>
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={loadAndCopySql}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg bg-[var(--accent)] text-white hover:bg-[var(--accent-hover)] transition-colors whitespace-nowrap"
                  >
                    {copiedSql ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedSql ? '已复制建表 SQL' : '一键复制 supabase_schema.sql'}
                  </button>
                  {config.schemaCheckError && config.supabaseConfigured && (
                    <span className="text-xs text-[var(--text-muted)]">
                      检测反馈：{config.schemaCheckError}
                    </span>
                  )}
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div className="max-w-md mx-auto academic-card rounded-2xl p-6 sm:p-8 space-y-6">
            <div className="flex items-center gap-1 p-1 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)]">
              <button
                type="button"
                onClick={() => {
                  setMode('login');
                  setError('');
                }}
                className={`flex-1 py-2 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
                  mode === 'login'
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                账号登录
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('signup');
                  setError('');
                }}
                className={`flex-1 py-2 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
                  mode === 'signup'
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                注册新账号
              </button>
            </div>

            <form onSubmit={handleSubmit} className="space-y-4">
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-[var(--text-secondary)]">
                  电子邮箱
                </label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@example.com"
                  className="w-full px-3.5 py-2.5 text-sm rounded-xl academic-input"
                />
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-[var(--text-secondary)]">
                  登录密码
                </label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="至少 6 位字符"
                  className="w-full px-3.5 py-2.5 text-sm rounded-xl academic-input"
                />
              </div>

              {error && (
                <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/25 text-xs text-red-600 dark:text-red-400">
                  {error}
                </div>
              )}

              {notice && (
                <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-xs text-emerald-700 dark:text-emerald-400">
                  {notice}
                </div>
              )}

              <button
                type="submit"
                disabled={loading}
                className="w-full py-2.5 px-4 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-60 text-white text-sm font-medium transition-colors inline-flex items-center justify-center gap-2"
              >
                {loading ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    处理中...
                  </>
                ) : mode === 'login' ? (
                  <>
                    <KeyRound className="w-4 h-4" />
                    登录并同步云端数据
                  </>
                ) : (
                  <>
                    <UserCheck className="w-4 h-4" />
                    创建独立考研账号
                  </>
                )}
              </button>
            </form>

            <div className="pt-3 border-t border-[var(--border-subtle)] text-xs text-[var(--text-muted)] flex items-center justify-between">
              <span>已启用 Supabase 行级多账号隔离</span>
              <span>手机 · 电脑通用</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
