import React, { useState } from 'react';
import { SupabaseClient } from '@supabase/supabase-js';
import { Check, Copy, Database, KeyRound, RefreshCw, UserCheck } from 'lucide-react';
import { PublicConfig } from '../types';

interface AuthGateProps {
  config: PublicConfig;
  supabase: SupabaseClient | null;
  onRefreshConfig: () => Promise<void>;
}

export const AuthGate: React.FC<AuthGateProps> = ({
  config,
  supabase,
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
    <div className="min-h-screen bg-slate-50 flex flex-col justify-center py-10 px-4 sm:px-6">
      <div className="max-w-3xl w-full mx-auto space-y-6">
        <div className="text-center space-y-2">
          <h1 className="text-3xl font-bold tracking-tight text-slate-900">
            研途智测
          </h1>
          <p className="text-sm text-slate-600 max-w-xl mx-auto">
            面向数学一、英语一与 408 的阶段模拟、手写拍照批改与分科查漏补缺云端工作台
          </p>
        </div>

        {needsSetup ? (
          <div className="bg-white border border-slate-200 rounded-xl p-6 sm:p-8 space-y-6">
            <div className="flex items-start justify-between gap-4 border-b border-slate-100 pb-4">
              <div className="space-y-1">
                <h2 className="text-lg font-semibold text-slate-900 flex items-center gap-2">
                  <Database className="w-5 h-5 text-blue-700" />
                  首次使用 · 云端环境初始化检查
                </h2>
                <p className="text-xs text-slate-500">
                  请按以下两步完成 Supabase 连接与建表，完成后即可多账号隔离并支持手机与电脑实时同步
                </p>
              </div>
              <button
                type="button"
                onClick={handleRecheck}
                disabled={checking}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${checking ? 'animate-spin' : ''}`} />
                重新检测
              </button>
            </div>

            <div className="space-y-4">
              <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-semibold text-slate-900">
                    步骤 1：在 AI Studio Settings → Secrets 中配置环境变量
                  </span>
                  <span className={`text-xs font-medium ${config.supabaseConfigured ? 'text-emerald-700' : 'text-amber-700'}`}>
                    {config.supabaseConfigured ? '已检测到环境变量' : '待配置'}
                  </span>
                </div>
                <p className="text-xs text-slate-600 leading-relaxed">
                  打开工作区顶部或左侧的 <strong>Settings → Secrets</strong>，添加以下变量并保存：
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 font-mono text-xs text-slate-800">
                  <div className="bg-white border border-slate-200 rounded px-2.5 py-1.5">SUPABASE_URL</div>
                  <div className="bg-white border border-slate-200 rounded px-2.5 py-1.5">SUPABASE_ANON_KEY</div>
                  <div className="bg-white border border-slate-200 rounded px-2.5 py-1.5">SUPABASE_SERVICE_ROLE_KEY</div>
                  <div className="bg-white border border-slate-200 rounded px-2.5 py-1.5">LLM_API_KEY (已配置 DeepSeek)</div>
                </div>
                <p className="text-xs text-slate-500">
                  若需调整 DeepSeek 文本推理模型，只需配置 <code className="font-mono">LLM_PROVIDER=openai_compatible</code>、<code className="font-mono">LLM_BASE_URL=https://api.deepseek.com/v1</code> 与 <code className="font-mono">LLM_TEXT_MODEL=deepseek-chat</code> 即可。
                </p>
              </div>

              <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-slate-900">
                    步骤 2：在 Supabase SQL Editor 执行建表与 RLS 隔离脚本
                  </span>
                  <span className={`text-xs font-medium whitespace-nowrap ${config.schemaReady ? 'text-emerald-700' : 'text-amber-700'}`}>
                    {config.schemaReady ? '数据表已就绪' : '待执行 SQL'}
                  </span>
                </div>
                <p className="text-xs text-slate-600 leading-relaxed">
                  登录 Supabase 后台进入 <strong>SQL Editor → New query</strong>，点击下方按钮复制完整脚本并点击 <strong>Run</strong>：
                </p>
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={loadAndCopySql}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg bg-blue-700 text-white hover:bg-blue-800 transition-colors whitespace-nowrap"
                  >
                    {copiedSql ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedSql ? '已复制建表 SQL' : '一键复制 supabase_schema.sql'}
                  </button>
                  {config.schemaCheckError && config.supabaseConfigured && (
                    <span className="text-xs text-slate-500">
                      检测反馈：{config.schemaCheckError}
                    </span>
                  )}
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div className="max-w-md mx-auto bg-white border border-slate-200 rounded-xl p-6 sm:p-8 space-y-6">
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              <button
                type="button"
                onClick={() => {
                  setMode('login');
                  setError('');
                }}
                className={`flex-1 py-2 text-sm font-medium rounded-md transition-colors whitespace-nowrap ${
                  mode === 'login'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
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
                className={`flex-1 py-2 text-sm font-medium rounded-md transition-colors whitespace-nowrap ${
                  mode === 'signup'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                注册新账号
              </button>
            </div>

            <form onSubmit={handleSubmit} className="space-y-4">
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-700">
                  电子邮箱
                </label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@example.com"
                  className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-700"
                />
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-700">
                  登录密码
                </label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="至少 6 位字符"
                  className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-700"
                />
              </div>

              {error && (
                <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
                  {error}
                </div>
              )}

              {notice && (
                <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-700">
                  {notice}
                </div>
              )}

              <button
                type="submit"
                disabled={loading}
                className="w-full py-2.5 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white text-sm font-medium transition-colors inline-flex items-center justify-center gap-2"
              >
                {mode === 'login' ? (
                  <KeyRound className="w-4 h-4" />
                ) : (
                  <UserCheck className="w-4 h-4" />
                )}
                {loading
                  ? '处理中...'
                  : mode === 'login'
                  ? '登录并同步云端数据'
                  : '创建独立考研账号'}
              </button>
            </form>

            <div className="pt-3 border-t border-slate-100 text-xs text-slate-500 flex items-center justify-between">
              <span>已启用 Supabase 行级多账号隔离</span>
              <span>手机 · 电脑通用</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
