import { useState, useEffect, useCallback, useRef } from 'react';
import { Link } from 'react-router-dom';
import { newsApi, NewsItem } from '@/lib/adminApi';
import { aiContentApi } from '@/lib/aiContentApi';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Plus, Edit, Trash2, Eye, EyeOff, AlertCircle } from 'lucide-react';

export default function NewsList() {
  const [list, setList] = useState<NewsItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState<number | null>(null);
  const lock = useRef(false);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const limit = 15;

  const fetchList = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const data = await newsApi.list(page, limit);
      setList(data.list); setTotal(data.total);
      if (!data.list.length && page > 1) setPage(previous => previous - 1);
    } catch (err) { setError(err instanceof Error ? err.message : '加载失败'); }
    finally { setLoading(false); }
  }, [page]);
  useEffect(() => { void fetchList(); }, [fetchList]);

  const handleDelete = async (item: NewsItem) => {
    if (lock.current) return;
    lock.current = true; setBusy(item.id); setError(''); setMessage('');
    try {
      if (item.ai_content_id) {
        const detail = await aiContentApi.get(item.ai_content_id);
        if (!window.confirm(`确认删除「${detail.content.title_zh}」当前版本 v${detail.content.version}？\n文章会从.com与.cn官网及新闻管理列表移除，原始Word、素材和操作记录保留在归档中；旧排期与运行中的AI任务将取消。`)) return;
        await aiContentApi.action(item.ai_content_id, 'delete', detail.content.version, { acknowledge_delete: true });
        setMessage('文章已从官网与新闻管理移除，原始素材和历史记录已保留。');
      } else {
        if (!window.confirm(`确定要删除「${item.title_zh}」吗？普通新闻删除后不可撤销。`)) return;
        await newsApi.delete(item.id);
        setMessage('文章已删除。');
      }
      await fetchList();
    } catch (err) { setError(err instanceof Error ? err.message : '删除失败'); }
    finally { lock.current = false; setBusy(null); }
  };

  const handleTogglePublish = async (item: NewsItem) => {
    if (lock.current) return;
    if (item.ai_content_id) { setError('AI管理稿请点击标题或编辑按钮，撤回后修改并重新审核发布。'); return; }
    lock.current = true; setBusy(item.id); setError('');
    try { await newsApi.update(item.id, { published: item.published ? 0 : 1 }); await fetchList(); }
    catch (err) { setError(err instanceof Error ? err.message : '操作失败'); }
    finally { lock.current = false; setBusy(null); }
  };
  const totalPages = Math.ceil(total / limit);

  return <div className="p-8">
    <div className="flex items-center justify-between mb-8">
      <div><h1 className="text-3xl font-bold text-industrial-dark">新闻管理</h1><p className="text-secondary mt-1">共 {total} 篇文章</p></div>
      <Link to="/admin/news/new"><Button className="bg-primary hover:bg-primary-hover gap-2"><Plus className="w-4 h-4" /> 发布新文章</Button></Link>
    </div>
    <p className="text-sm text-secondary mb-4">点击文章标题或编辑按钮进入编辑。AI文章在运营详情中修改；已发布稿先确认撤回，再编辑并重新审核。删除AI文章会下架并归档，不丢失原件。</p>
    {error && <div role="alert" className="flex items-center gap-2 text-red-600 bg-red-50 p-4 rounded-lg mb-6"><AlertCircle className="w-5 h-5" /> {error}</div>}
    {message && <p role="status" className="text-green-700 bg-green-50 p-4 rounded-lg mb-6">{message}</p>}
    <Card className="border-none shadow-sm"><CardContent className="p-0">
      {loading ? <div className="flex justify-center py-20"><div className="animate-spin rounded-full h-10 w-10 border-b-2 border-primary" /></div> : list.length === 0 ?
        <div className="text-center py-20"><p className="text-secondary mb-4">暂无文章</p><Link to="/admin/news/new"><Button className="bg-primary hover:bg-primary-hover gap-2"><Plus className="w-4 h-4" /> 发布第一篇文章</Button></Link></div> :
        <div className="divide-y">{list.map(item => <div key={item.id} className="flex items-center gap-4 p-4 hover:bg-gray-50 transition-colors">
          {item.image && <img src={item.image} alt={item.title_zh} className="w-16 h-12 object-cover rounded-lg flex-shrink-0" />}
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 mb-1"><span className={`text-xs px-2 py-0.5 rounded-full ${item.published ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-500'}`}>{item.published ? '已发布' : '草稿'}</span>
              {item.category_zh && <span className="text-xs px-2 py-0.5 bg-blue-100 text-blue-700 rounded-full">{item.category_zh}</span>}
              {item.ai_content_id && <Link className="text-xs text-primary underline" to={`/admin/ai-content/${item.ai_content_id}`}>AI运营管理 #{item.ai_content_id}</Link>}
            </div>
            <Link to={`/admin/news/${item.id}`} className="block font-medium text-industrial-dark truncate hover:text-primary hover:underline">{item.title_zh}</Link>
            {item.summary_zh && <p className="text-sm text-secondary truncate mt-0.5">{item.summary_zh}</p>}
            <p className="text-xs text-gray-400 mt-1">{item.created_at?.slice(0, 10)}</p>
          </div>
          <div className="flex items-center gap-2 flex-shrink-0">
            <Button variant="ghost" size="sm" onClick={() => void handleTogglePublish(item)} disabled={busy !== null || !!item.ai_content_id} aria-label={`${item.published ? '设为草稿' : '发布'}：${item.title_zh}`} title={item.ai_content_id ? '点击编辑，在运营详情撤回修改或重新审核发布' : item.published ? '设为草稿' : '发布'} className="text-gray-500 hover:text-primary">{item.published ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}</Button>
            <Button asChild variant="ghost" size="sm" className="text-gray-500 hover:text-primary"><Link to={`/admin/news/${item.id}`} aria-label={`编辑：${item.title_zh}`} title="编辑文章"><Edit className="w-4 h-4" /></Link></Button>
            <Button variant="ghost" size="sm" onClick={() => void handleDelete(item)} disabled={busy !== null} aria-label={`删除：${item.title_zh}`} title={item.ai_content_id ? '删除并下架，保留原件与历史记录' : '删除文章'} className="text-gray-500 hover:text-red-500"><Trash2 className="w-4 h-4" /></Button>
          </div>
        </div>)}</div>}
    </CardContent></Card>
    {totalPages > 1 && <div className="flex justify-center gap-2 mt-6"><Button variant="outline" disabled={page <= 1 || busy !== null} onClick={() => setPage(p => p - 1)}>上一页</Button><span className="flex items-center px-4 text-sm text-secondary">{page} / {totalPages}</span><Button variant="outline" disabled={page >= totalPages || busy !== null} onClick={() => setPage(p => p + 1)}>下一页</Button></div>}
  </div>;
}
