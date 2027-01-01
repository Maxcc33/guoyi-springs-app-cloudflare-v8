import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, RefreshCw, Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { aiContentApi, AIContent as Content, AIImportResult, AIListParams, AIStatus, AI_STATUSES, AI_CATEGORIES, AILog, beijingTime, errorMessage, stringList } from '@/lib/aiContentApi';
import AIContentSettings from './AIContentSettings';
import AIWorkflowSteps from '@/components/admin/AIWorkflowSteps';

const selectClass = 'h-10 w-full min-w-0 max-w-full rounded-md border border-input bg-background px-3 text-sm';
type ImportRow = { filename: string; progress: number; state: 'waiting' | 'uploading' | 'success' | 'duplicate' | 'failed'; result?: AIImportResult; error?: string };

export default function AIContent() {
  const [tab, setTab] = useState(() => new URLSearchParams(window.location.search).get('tab') === 'settings' ? 'settings' : 'materials');
  const [list, setList] = useState<Content[]>([]);
  const [stats, setStats] = useState<Partial<Record<AIStatus, number>> | null>(null);
  const [total, setTotal] = useState(0);
  const [filters, setFilters] = useState({ q: '', status: '', category: '', from: '', to: '' });
  const [query, setQuery] = useState<AIListParams>({ page: 1, limit: 20 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [rows, setRows] = useState<ImportRow[]>([]);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState('');
  const [sourceMessage, setSourceMessage] = useState('');
  const importLock = useRef(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const requestID = useRef(0);
  const [logs, setLogs] = useState<AILog[]>([]);
  const [logsLoading, setLogsLoading] = useState(false);
  const [logsError, setLogsError] = useState('');

  const load = useCallback(async () => {
    const request = ++requestID.current;
    setLoading(true); setError('');
    try {
      const data = await aiContentApi.list(query);
      if (request !== requestID.current) return;
      setList(data.list); setTotal(data.total); setStats(data.stats);
    } catch (err) { if (request === requestID.current) setError(errorMessage(err)); }
    finally { if (request === requestID.current) setLoading(false); }
  }, [query]);
  const cancelRequests = useCallback(() => { requestID.current++; }, []);
  useEffect(() => { void load(); return cancelRequests; }, [load, cancelRequests]);
  useEffect(() => {
    let active = true;
    aiContentApi.config().then(config => {
      if (!active) return;
      setSourceMessage(config.source_configured === true ? '原件加密服务已配置。' : config.source_configured === false ? '原件加密服务未配置，Word导入将返回503。' : '后端未返回原件加密配置状态，导入结果以真实API为准。');
    }).catch(err => { if (active) setSourceMessage(`无法读取原件加密配置：${errorMessage(err)}`); });
    return () => { active = false; };
  }, []);
  const loadLogs = useCallback(async () => {
    setLogsLoading(true); setLogsError('');
    try { setLogs((await aiContentApi.logs()).list); }
    catch (err) { setLogsError(errorMessage(err)); }
    finally { setLogsLoading(false); }
  }, []);
  useEffect(() => { if (tab === 'logs') void loadLogs(); }, [tab, loadLogs]);

  const importFiles = async (files: File[]) => {
    if (importLock.current || !files.length) return;
    setImportError('');
    if (files.length > 30) { setImportError('每批最多30份Word文件，请分批导入。'); return; }
    if (files.some(file => !/\.docx$/i.test(file.name))) { setImportError('仅支持 .docx 文件，旧版 .doc 请先另存为 .docx。'); return; }
    importLock.current = true; setImporting(true);
    setRows(files.map(file => ({ filename: file.name, progress: 0, state: 'waiting' })));
    const patch = (index: number, data: Partial<ImportRow>) => setRows(old => old.map((row, i) => i === index ? { ...row, ...data } : row));
    try {
      for (let i = 0; i < files.length; i++) {
        patch(i, { state: 'uploading' });
        try {
          const result = await aiContentApi.importFile(files[i], progress => patch(i, { progress }));
          patch(i, { progress: 100, result, state: result.duplicate ? 'duplicate' : result.success ? 'success' : 'failed', error: result.error });
        } catch (err) { patch(i, { state: 'failed', error: errorMessage(err) }); }
      }
      await load();
    } finally { importLock.current = false; setImporting(false); if (fileInput.current) fileInput.current.value = ''; }
  };
  const completed = rows.filter(row => ['success', 'duplicate', 'failed'].includes(row.state)).length;
  const pages = Math.max(1, Math.ceil(total / 20));
  const page = query.page || 1;

  return <div className="min-w-0 w-full space-y-6 p-4 [overflow-wrap:anywhere] sm:p-6 lg:p-8 [&_input]:min-w-0 [&_textarea]:min-w-0">
    <div className="flex flex-wrap items-center justify-between gap-4">
      <div className="min-w-0 w-full sm:w-auto sm:flex-1"><h1 className="text-2xl font-bold text-industrial-dark sm:text-3xl">AI内容运营中心</h1><p className="text-sm text-secondary mt-1">从Word素材开始，逐篇完成整理、配图、审核与发布。</p></div>
      <Button type="button" className="h-auto min-h-10 max-w-full whitespace-normal" variant="outline" onClick={() => setTab('settings')}>一次性配置：火山AI / 企业事实 / 排期</Button>
    </div>
    <AIWorkflowSteps currentStep={1} interactive={false} />
    {error && <div role="alert" className="min-w-0 flex gap-2 bg-red-50 text-red-600 p-4 rounded-lg"><AlertCircle className="w-5 h-5 shrink-0" />{error}</div>}
    <div className="grid w-full min-w-0 grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3" role="tablist" aria-label="运营模块">
      {[['materials', '素材管理 / Word导入'], ['logs', '聚合发布日志'], ['settings', '企业事实 / AI与排期配置']].map(([key, label]) => <Button className="h-auto min-h-10 max-w-full whitespace-normal w-full min-w-0" key={key} role="tab" aria-selected={tab === key} variant={tab === key ? 'default' : 'outline'} onClick={() => setTab(key)}>{label}</Button>)}
    </div>
    {tab === 'materials' && <>
      <Card className="min-w-0 border-none shadow-sm"><CardHeader className="min-w-0 p-4 sm:p-6"><CardTitle className="min-w-0 text-xl leading-snug sm:text-2xl">批量导入Word素材</CardTitle></CardHeader><CardContent className="min-w-0 space-y-4 p-4 pt-0 sm:p-6 sm:pt-0">
        <h2 className="text-sm font-medium text-primary">第1步 · 导入原始素材</h2>
        <p className="text-sm text-secondary">每批最多30份DOCX，逐份上传与解析；重复文件由服务端内容哈希判定。请保持页面打开至完成。上传100%后仍需等待解析结果。</p>
        <p className="text-sm text-amber-800">{sourceMessage}</p>
        <details className="rounded-lg border p-3 text-sm text-secondary"><summary className="cursor-pointer font-medium">原Word保存与管理员配置说明</summary><p className="mt-2">管理员须在Cloudflare Pages配置server-only CONTENT_SOURCE_ENCRYPTION_KEY（32字节加密密钥，编码遵循部署说明），本页不输入密钥。原Word加密保存，不通过公共R2链接暴露。</p></details>
        <input ref={fileInput} type="file" multiple accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document" disabled={importing} className="hidden" onChange={e => void importFiles(Array.from(e.target.files || []))} />
        <Button disabled={importing} onClick={() => fileInput.current?.click()} className="h-auto min-h-10 max-w-full whitespace-normal gap-2"><Upload className="w-4 h-4" />{importing ? completed === rows.length ? '导入完成，正在刷新素材库…' : `正在导入 ${completed + 1}/${rows.length}` : '选择Word文件并导入'}</Button>
        {importError && <p role="alert" className="text-red-600">{importError}</p>}
        {rows.length > 0 && <div className="space-y-3">
          <p className="text-sm">完成 {completed}/{rows.length}；成功 {rows.filter(r => r.state === 'success').length}；重复 {rows.filter(r => r.state === 'duplicate').length}；失败 {rows.filter(r => r.state === 'failed').length}</p>
          <progress className="w-full h-2" value={completed} max={rows.length} aria-label="整批导入进度" />
          <div className="min-w-0 divide-y max-h-96 overflow-y-auto">{rows.map((row, index) => <div key={index} className="py-3 text-sm space-y-1">
            <div className="flex flex-wrap justify-between gap-2"><span className="min-w-0 font-medium break-all">{index + 1}. {row.filename}</span><span>{({ waiting: '等待', uploading: row.progress === 100 ? '解析中' : `上传 ${row.progress}%`, success: '成功', duplicate: '重复（未新建）', failed: '失败' })[row.state]}</span></div>
            {row.state === 'uploading' && <progress value={row.progress} max={100} className="w-full h-1" aria-label={`${row.filename}上传进度`} />}
            {row.error && <p className="text-red-600" role="alert">{row.error}</p>}
            {stringList(row.result?.warnings).map((warning, i) => <p key={i} className="text-amber-700">警告：{warning}</p>)}
            {row.result?.id && <Link className="text-primary underline" to={`/admin/ai-content/${row.result.id}`}>查看{row.state === 'duplicate' ? '已有素材' : '导入结果'}</Link>}
          </div>)}</div>
        </div>}
      </CardContent></Card>
      <Card className="min-w-0 border-none shadow-sm"><CardHeader className="min-w-0 p-4 sm:p-6"><CardTitle className="min-w-0 text-xl leading-snug sm:text-2xl">素材库（{error ? '读取失败' : `共 ${total} 份`}）</CardTitle></CardHeader><CardContent className="min-w-0 space-y-4 p-4 pt-0 sm:p-6 sm:pt-0">
        <div className="flex flex-wrap items-center justify-between gap-3"><div className="min-w-0"><h2 className="text-sm font-medium text-primary">继续第2—5步 · 选择一篇素材进入详情</h2><p className="mt-1 text-sm text-secondary">在详情中依次整理与翻译、配图、人工审核、排期发布；AI整理不会自动发布。</p></div><Button className="h-auto min-h-10 max-w-full whitespace-normal" variant="outline" disabled={loading} onClick={() => void load()}><RefreshCw className="w-4 h-4 mr-2" />刷新状态</Button></div>
        <form className="grid min-w-0 grid-cols-1 items-end gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:flex xl:flex-wrap" onSubmit={e => {
          e.preventDefault();
          if (filters.from && filters.to && filters.from > filters.to) { setError('开始日期不能晚于结束日期'); return; }
          setQuery({ ...filters, from: filters.from ? new Date(`${filters.from}T00:00:00+08:00`).toISOString() : '', to: filters.to ? new Date(`${filters.to}T23:59:59.999+08:00`).toISOString() : '', page: 1, limit: 20 });
        }}>
          <label className="min-w-0 space-y-1 xl:flex-1 xl:basis-48"><span className="text-sm">搜索标题 / 正文</span><Input value={filters.q} onChange={e => setFilters(f => ({ ...f, q: e.target.value }))} placeholder="输入关键词" /></label>
          <label className="min-w-0 space-y-1 xl:flex-1 xl:basis-40"><span className="block text-sm">状态</span><select className={selectClass} value={filters.status} onChange={e => setFilters(f => ({ ...f, status: e.target.value }))}><option value="">全部状态</option>{Object.entries(AI_STATUSES).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
          <label className="min-w-0 space-y-1 xl:flex-1 xl:basis-40"><span className="block text-sm">分类</span><select className={selectClass} value={filters.category} onChange={e => setFilters(f => ({ ...f, category: e.target.value }))}><option value="">全部分类</option>{AI_CATEGORIES.map(cat => <option key={cat.zh} value={cat.zh}>{cat.zh}</option>)}</select></label>
          <label className="min-w-0 space-y-1 xl:flex-1 xl:basis-40"><span className="text-sm">开始日期</span><Input className="min-w-0 max-w-full appearance-none [&::-webkit-date-and-time-value]:min-w-0 [&::-webkit-date-and-time-value]:text-left [&::-webkit-datetime-edit]:p-0" type="date" value={filters.from} onChange={e => setFilters(f => ({ ...f, from: e.target.value }))} /></label>
          <label className="min-w-0 space-y-1 xl:flex-1 xl:basis-40"><span className="text-sm">结束日期</span><Input className="min-w-0 max-w-full appearance-none [&::-webkit-date-and-time-value]:min-w-0 [&::-webkit-date-and-time-value]:text-left [&::-webkit-datetime-edit]:p-0" type="date" value={filters.to} onChange={e => setFilters(f => ({ ...f, to: e.target.value }))} /></label>
          <Button className="h-auto min-h-10 max-w-full whitespace-normal" type="submit" disabled={loading}>筛选</Button><Button className="h-auto min-h-10 max-w-full whitespace-normal" type="button" variant="outline" onClick={() => { setFilters({ q: '', status: '', category: '', from: '', to: '' }); setQuery({ page: 1, limit: 20 }); }}>重置</Button>
        </form>
        {loading ? <p className="py-10 text-center text-secondary">加载中…</p> : error ? <p className="py-10 text-center text-red-600">未能读取最新素材，修复上述错误后刷新重试。</p> : list.length === 0 ? <p className="py-10 text-center text-secondary">没有符合条件的素材</p> : <div className="divide-y">{list.map(item => <div key={item.id} className="flex min-w-0 flex-col items-start gap-3 py-4 sm:flex-row sm:flex-wrap sm:items-center sm:gap-4">
          {item.image && <img src={item.image} alt="素材封面" className="w-16 h-12 shrink-0 object-cover rounded" />}
          <div className="min-w-0 w-full sm:w-auto sm:flex-1"><div className="flex flex-wrap gap-2 items-center"><span className="text-xs rounded-full px-2 py-1 bg-blue-50 text-blue-700">{AI_STATUSES[item.status] || item.status}</span><span className="text-xs text-secondary">{item.category_zh} · v{item.version}</span></div><p className="font-medium mt-2">{item.title_zh || `未命名素材 #${item.id}`}</p><p className="text-sm text-secondary line-clamp-2">{item.summary_zh}</p><p className="text-xs text-gray-400 mt-1">更新：{beijingTime(item.updated_at)}（北京时间）{item.scheduled_at ? ` · 排期：${beijingTime(item.scheduled_at)}` : ''}</p></div>
          <Link to={`/admin/ai-content/${item.id}`}><Button className="h-auto min-h-10 max-w-full whitespace-normal" variant="outline">编辑 / 查看</Button></Link>
        </div>)}</div>}
        <div className="flex flex-wrap justify-center items-center gap-2 sm:gap-3"><Button className="h-auto min-h-10 max-w-full whitespace-normal" variant="outline" disabled={loading || page <= 1} onClick={() => setQuery(q => ({ ...q, page: page - 1 }))}>上一页</Button><span className="text-sm">{page} / {pages}</span><Button className="h-auto min-h-10 max-w-full whitespace-normal" variant="outline" disabled={loading || page >= pages} onClick={() => setQuery(q => ({ ...q, page: page + 1 }))}>下一页</Button></div>
      </CardContent></Card>
      <section aria-label="素材状态统计" className="min-w-0 rounded-lg border bg-white p-4"><h2 className="mb-3 text-sm font-medium text-secondary">状态概览 · 点击筛选素材</h2><div className="flex min-w-0 flex-wrap gap-2">
        {(Object.entries(AI_STATUSES) as [AIStatus, string][]).map(([status, label]) => <button type="button" key={status} onClick={() => { setFilters(f => ({ ...f, status })); setQuery(q => ({ ...q, status, page: 1 })); }} className={`min-w-0 rounded-md border px-3 py-2 text-sm ${query.status === status ? 'border-primary bg-primary/5' : 'border-gray-200'}`}><span className="text-secondary">{label}</span><span className="ml-2 font-semibold">{stats ? stats[status] ?? 0 : '—'}</span></button>)}
      </div></section>
    </>}
    {tab === 'logs' && <Card className="min-w-0 border-none shadow-sm"><CardHeader className="min-w-0 flex flex-row flex-wrap items-center justify-between gap-3 space-y-0 p-4 sm:p-6"><CardTitle className="min-w-0 text-xl leading-snug sm:text-2xl">聚合发布日志</CardTitle><Button className="h-auto min-h-10 max-w-full whitespace-normal" variant="outline" disabled={logsLoading} onClick={() => void loadLogs()}>刷新日志</Button></CardHeader><CardContent className="min-w-0 p-4 pt-0 sm:p-6 sm:pt-0">
      {logsError && <p role="alert" className="text-red-600 mb-4">{logsError}</p>}
      {logsLoading ? <p>加载中…</p> : logs.length === 0 ? <p className="text-secondary">暂无发布记录</p> : <div className="divide-y">{logs.map(log => <div key={log.id} className="py-3 space-y-1 text-sm"><div className="flex flex-wrap gap-3"><Link className="text-primary underline" to={`/admin/ai-content/${log.content_id}`}>素材 #{log.content_id}</Link><span>{AI_STATUSES[log.status as AIStatus] || log.status}</span><span className="text-secondary">{beijingTime(log.created_at)}（北京时间） · 尝试 {log.attempt ?? '—'}</span></div><p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{log.message}</p></div>)}</div>}
    </CardContent></Card>}
    {tab === 'settings' && <AIContentSettings />}
  </div>;
}
