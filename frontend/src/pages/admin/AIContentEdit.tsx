import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, AlertCircle, Save, RefreshCw, Download } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { uploadImageAsset } from '@/lib/adminApi';
import { buildImagePrompt, imageSourceLabel, imageModelLabel, latestTaskIsImage, validateImageFile, ManualImageSource } from '@/lib/aiImageWorkflow';
import AIWorkflowSteps from '@/components/admin/AIWorkflowSteps';
import { aiContentApi, AIAction, AIDetail, AIContent, AIConfig, AI_STATUSES, AI_CATEGORIES, AIStatus, plainBody, stringList, missingEnglishFields, beijingTime, beijingInputToUTC, nextWeekSuggestions, errorMessage } from '@/lib/aiContentApi';
import { aiServiceConfigMissing, AI_CONFIG_COMPLETE_MESSAGE } from '@/lib/aiServiceProviders';

type EditForm = {
  title_zh: string; title_en: string; category_zh: string; category_en: string;
  summary_zh: string; summary_en: string; content_zh: string; content_en: string;
  seo_title: string; seo_description: string; keywords: string; image: string; image_prompt: string;
};
const formFrom = (content: AIContent): EditForm => ({
  title_zh: content.title_zh || '', title_en: content.title_en || '',
  category_zh: content.category_zh || AI_CATEGORIES[0].zh, category_en: content.category_en || AI_CATEGORIES[0].en,
  summary_zh: content.summary_zh || '', summary_en: content.summary_en || '',
  content_zh: plainBody(content.content_zh), content_en: plainBody(content.content_en),
  seo_title: content.seo_title || '', seo_description: content.seo_description || '',
  keywords: stringList(content.keywords).join(', '), image: content.image || '', image_prompt: content.image_prompt || '',
});
const showJSON = (value: unknown) => {
  if (typeof value === 'string') { try { return JSON.stringify(JSON.parse(value), null, 2); } catch { return value; } }
  return JSON.stringify(value, null, 2) || '—';
};
const actionNames: Record<AIAction, string> = { process: 'AI整理文章', translate: '一键翻译英文', image: '生成图片', attach_image: '设置封面', submit_review: '提交审核', approve: '审核通过', reject: '退回修改', schedule: '确认排期', cancel_schedule: '取消排期', retry: '手动重试', publish_now: '立即发布', archive: '归档', withdraw: '撤回修改', delete: '删除文章' };

export default function AIContentEdit() {
  const { id } = useParams<{ id: string }>();
  const contentID = Number(id);
  const [detail, setDetail] = useState<AIDetail | null>(null);
  const [form, setForm] = useState<EditForm | null>(null);
  const [savedForm, setSavedForm] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const lock = useRef(false);
  const requestID = useRef(0);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [note, setNote] = useState('');
  const [acknowledged, setAcknowledged] = useState(false);
  const [scheduledAt, setScheduledAt] = useState('');
  const [configMessage, setConfigMessage] = useState('');
  const [configLoading, setConfigLoading] = useState(false);
  const configRequestID = useRef(0);
  const [scheduleConfig, setScheduleConfig] = useState<AIConfig['schedule'] | null>(null);
  const [serviceConfig, setServiceConfig] = useState<AIConfig | null>(null);
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imageSource, setImageSource] = useState<ManualImageSource>('manual_upload');
  const [hasUploadedAsset, setHasUploadedAsset] = useState(false);
  const uploadedAsset = useRef<{ file: File; url: string; key: string } | null>(null);
  const imageFileInput = useRef<HTMLInputElement>(null);
  const dirty = form !== null && JSON.stringify(form) !== savedForm;
  const disabled = !!busy || loading;
  const content = detail?.content;

  const load = useCallback(async () => {
    if (!Number.isInteger(contentID) || contentID < 1) { setError('素材ID无效'); setLoading(false); return; }
    const request = ++requestID.current;
    setLoading(true);
    try {
      const data = await aiContentApi.get(contentID);
      if (request !== requestID.current) return;
      const nextForm = formFrom(data.content);
      setDetail({ ...data, tasks: data.tasks || [], reviews: data.reviews || [], schedules: data.schedules || [], logs: data.logs || [], images: data.images || [] });
      setForm(nextForm); setSavedForm(JSON.stringify(nextForm)); setAcknowledged(false);
    } catch (err) { if (request === requestID.current) { setError(errorMessage(err)); throw err; } }
    finally { if (request === requestID.current) setLoading(false); }
  }, [contentID]);
  const cancelRequests = useCallback(() => { requestID.current++; }, []);
  useEffect(() => {
    setDetail(null); setForm(null); setError(''); setMessage(''); setNote(''); setScheduledAt('');
    setImageFile(null); setImageSource('manual_upload'); setHasUploadedAsset(false); uploadedAsset.current = null;
    void load().catch(() => undefined);
    return cancelRequests;
  }, [load, cancelRequests]);
  const loadConfig = useCallback(async () => {
    const request = ++configRequestID.current;
    setConfigLoading(true); setScheduleConfig(null); setServiceConfig(null); setConfigMessage('正在重新读取AI配置（仅GET，不调用生成API）…');
    try {
      const config = await aiContentApi.config();
      if (request !== configRequestID.current) return;
      setScheduleConfig(config.schedule); setServiceConfig(config);
      const textMissing = aiServiceConfigMissing(config, 'text');
      const imageMissing = aiServiceConfigMissing(config, 'image');
      const services = [
        textMissing.length ? `文本AI未配置：${textMissing.join('、')}` : `文本AI：${AI_CONFIG_COMPLETE_MESSAGE}`,
        imageMissing.length ? `图片AI未配置：${imageMissing.join('、')}` : `图片AI：${AI_CONFIG_COMPLETE_MESSAGE}`,
        config.r2_configured === false ? '图片存储：R2绑定或R2_PUBLIC_URL未完整配置' : config.r2_configured === true ? '图片存储：R2配置项已齐全，实际结果以上传/生成接口为准' : '图片存储：服务端未返回R2状态，以接口实际结果为准',
      ];
      setConfigMessage(`${services.join('；')}。`);
    } catch (err) {
      if (request === configRequestID.current) setConfigMessage(`服务配置读取失败：${errorMessage(err)}。不影响手工编辑或本地提示词；上传以R2接口实际结果为准。`);
    } finally { if (request === configRequestID.current) setConfigLoading(false); }
  }, []);
  useEffect(() => { void loadConfig(); return () => { configRequestID.current++; }; }, [contentID, loadConfig]);
  useEffect(() => {
    if (content?.status !== 'processing' || dirty || disabled) return;
    const timer = setTimeout(() => { if (!lock.current) void load().catch(() => undefined); }, 5000);
    return () => clearTimeout(timer);
  }, [content?.status, content?.updated_at, dirty, disabled, load]);

  const setField = (key: keyof EditForm, value: string) => { setForm(old => old ? { ...old, [key]: value } : old); setAcknowledged(false); setMessage(''); };
  const discardChanges = () => {
    if (lock.current || disabled || !content || !dirty || !canEdit) return;
    if (!window.confirm('确认放弃本页尚未保存的内容和Prompt修改？已保存的文章、图片、审核与排期保持不变。')) return;
    setForm(formFrom(content)); setAcknowledged(false); setError('');
    setMessage('已恢复上次保存的内容，未调用API，未修改文章版本、审核或排期。');
  };
  const save = async () => {
    if (lock.current || loading || !content || !form || !dirty || !canEdit) return;
    if (!AI_CATEGORIES.some(cat => cat.zh === form.category_zh && cat.en === form.category_en)) { setError('请选择固定的文章分类'); return; }
    lock.current = true; setBusy('保存'); setError(''); setMessage('');
    try {
      await aiContentApi.update(contentID, { ...form, keywords: form.keywords.split(/[,，\n]/).map(word => word.trim()).filter(Boolean), version: content.version });
      setMessage('保存成功。正文、封面或其他内容修改后，原审核已失效、排期已取消，必须重新提交人工审核。');
      await load();
    } catch (err) { setError(`${errorMessage(err)}；若版本冲突，请刷新查看最新内容后重新编辑。`); }
    finally { lock.current = false; setBusy(''); }
  };
  const recoverManualEditing = async () => {
    if (lock.current || !content || content.status !== 'processing' || dirty || loading) return;
    if (!window.confirm('确认取消旧AI任务并恢复人工编辑？\n当前工作稿内容将保留，旧AI任务的晚到结果将失效；素材转为草稿且版本加1，原审核失效、排期取消，后续必须重新提交人工审核。')) return;
    lock.current = true; setBusy('恢复人工编辑'); setError(''); setMessage('');
    try {
      // 编辑契约要求至少一个可编辑字段；保留当前值，由服务端取消旧任务并递增版本。
      await aiContentApi.update(contentID, { image_prompt: content.image_prompt || '', version: content.version });
      await load();
      setMessage('恢复请求成功，状态与任务记录已刷新。旧AI任务结果不能覆盖新版本；后续编辑必须重新提交人工审核。');
    } catch (err) {
      const recoveryError = `${errorMessage(err)}；恢复请求未确认成功，请查看最新状态与任务记录；若版本冲突，请刷新后重试。`;
      await load().catch(() => undefined);
      setError(recoveryError);
    }
    finally { lock.current = false; setBusy(''); }
  };
  const runAction = async (action: AIAction, extra: Record<string, unknown> = {}) => {
    if (lock.current || !content || dirty || loading) return;
    if (['image', 'attach_image', 'process', 'translate'].includes(action) && !canEdit) return;
    if (action === 'retry' && latestTaskIsImage(detail?.tasks || [])) {
      setError('最近任务是图片生成，不能通用重试。请先核对图片库与任务记录，确认是否已生成或收费，再使用“生成图片”或“重新生成图片”明确确认新生成；不会自动重试付费服务。');
      return;
    }
    if (action === 'approve' && !acknowledged) { setError('请先明确确认已人工核对全文和所有警告'); return; }
    if (action === 'reject' && !note.trim()) { setError('退回修改必须填写审核意见'); return; }
    const confirmation: Partial<Record<AIAction, string>> = {
      approve: `确认通过版本 v${content.version} 的人工审核？请确保企业事实、中文英文内容、图片与警告均已核实。`,
      publish_now: '确认立即发布此已审核版本到官网？', archive: '确认归档此素材？原始文件及历史记录会保留；已发布稿需先撤回。',
      withdraw: '确认撤回此已发布文章并进入修改流程？文章会从.com与.cn两站暂时下架，修改后必须重新人工审核才能发布。已发布新闻ID与历史记录由服务端保留。',
      process: '确认调用文本API整理文章（可能收费）？\nAI整理可能改写当前工作稿并使已有审核与排期失效，必须重新人工审核；不会自动重试。',
      translate: '确认调用文本API重新翻译英文（可能收费）？\n将根据已保存的中文标题、摘要和正文翻译。当前英文标题、摘要和正文将被替换，中文、SEO和图片不会改写。原审核与排期将失效，翻译后必须重新人工审核；不会自动重试。',
      submit_review: missingEnglishFields(content).length ? '当前缺少英文内容，提交审核将自动调用文本API翻译（可能收费），是否继续？\n翻译后须人工核对中英文及所有警告，也可取消并先手工补齐英文；不会自动重试。' : undefined,
      image: '确认调用图片API收费服务进行一次新生成？\n生成后自动设为封面，原审核失效、排期取消，必须重新审核；不会自动重试。\n若上次失败、超时或网络中断，计费和结果可能未知，请先核对图片库、任务记录及服务商账单，再确认新生成。',
      retry: '确认手工重试失败任务？服务未配置时仍将失败，不会绕过人工审核。若为图片任务，请核对结果与计费后使用图片生成按钮明确确认新生成，不能通用重试。',
      attach_image: '确认将此图片设为封面？原审核和排期将失效，需要重新审核。',
      delete: `确认删除当前版本 v${content.version} 的「${content.title_zh}」？文章将从.com与.cn官网及新闻管理列表移除，原始Word、素材与历史记录保留在归档中；排期和运行中的AI任务取消。`,
    };
    if (confirmation[action] && !window.confirm(confirmation[action])) return;
    lock.current = true; setBusy(actionNames[action]); setError(''); setMessage('');
    try {
      // Each explicitly confirmed new image operation gets one key; no automatic paid retry.
      const requestExtra = action === 'image' ? { ...extra, idempotency_key: crypto.randomUUID() } : extra;
      const result = await aiContentApi.action(contentID, action, content.version, requestExtra);
      const reviewMessage = result.translated ? '缺失英文已由服务端自动补齐；请核对最新版本的中英文内容后再审核通过。' : '请核对当前版本的中英文内容后再审核通过。';
      setMessage(action === 'delete' ? '文章已下架并归档，从官网与新闻管理列表移除。原始Word、图片和历史记录保留，可点击“返回新闻管理”继续操作。' : `${actionNames[action]}请求成功，以下状态与记录以服务器返回为准。${['process', 'translate', 'image', 'attach_image'].includes(action) ? '中英文内容或封面变更后必须重新审核。' : action === 'submit_review' ? reviewMessage : ''}`);
      setNote(''); await load();
    } catch (err) {
      const actionError = action === 'image'
        ? `${errorMessage(err)}；图片请求未确认成功。失败、超时或网络中断时计费和结果可能未知，未自动重试。请核对图片库、任务记录与服务商账单；确认需要新生成后，再手动点击图片生成按钮并确认收费。`
        : `${errorMessage(err)}；请求未确认成功，请查看当前状态与任务记录后重试。`;
      await load().catch(() => undefined);
      setError(actionError);
    }
    finally { lock.current = false; setBusy(''); }
  };
  const schedule = () => {
    try { const utc = beijingInputToUTC(scheduledAt); if (!window.confirm(`确认北京时间 ${scheduledAt.replace('T', ' ')} 排期？\nUTC存储：${utc}`)) return; void runAction('schedule', { scheduled_at: utc }); }
    catch (err) { setError(errorMessage(err)); }
  };
  const refresh = () => {
    if (lock.current || loading || configLoading) return;
    if (dirty && !window.confirm('刷新将丢弃未保存修改，是否继续？')) return;
    setError(''); void load().catch(() => undefined); void loadConfig();
  };
  const refreshAIConfig = () => {
    if (lock.current || configLoading) return;
    // GET-only: never reload article fields or lose an unsaved image prompt.
    void loadConfig();
  };
  const download = async () => {
    if (lock.current || !detail?.source) return;
    lock.current = true; setBusy('下载原始Word'); setError('');
    try { await aiContentApi.downloadSource(detail.source.id, detail.source.filename); }
    catch (err) { setError(errorMessage(err)); }
    finally { lock.current = false; setBusy(''); }
  };

  const generateLocalPrompt = () => {
    if (lock.current || disabled || !canEdit || !form) return;
    setError('');
    setField('image_prompt', buildImagePrompt({ ...form, image_suggestions: content?.image_suggestions }));
    setMessage('配图提示词已在本地生成，未调用任何AI或收费API。请点击上方固定栏的“保存内容（重新审核）”，保存成功后即可解锁翻译、上传和生图；图片API还需配置完成。');
  };
  const copyPrompt = async () => {
    if (lock.current || disabled || !canEdit || !form?.image_prompt.trim()) return;
    lock.current = true; setBusy('复制提示词'); setError(''); setMessage('');
    try {
      if (!navigator.clipboard?.writeText) throw new Error('浏览器不支持剪贴板');
      await navigator.clipboard.writeText(form.image_prompt);
      setMessage('提示词已复制到剪贴板，可用于人工核对或保存；未调用AI、未收费，也未打开或提交到外部工具。');
    } catch {
      setError('复制失败：请在仍然可见的“图片生成Prompt”文本框中全选并手工复制。未调用AI或提交到外部工具。');
    } finally { lock.current = false; setBusy(''); }
  };
  const chooseImageFile = (file: File | null) => {
    if (lock.current || disabled || !canEdit) return;
    uploadedAsset.current = null; setHasUploadedAsset(false); setImageFile(null); setMessage(''); setError('');
    if (!file) return;
    const fileError = validateImageFile(file);
    if (fileError) { setError(fileError); if (imageFileInput.current) imageFileInput.current.value = ''; return; }
    setImageFile(file);
  };
  const uploadToLibrary = async () => {
    if (lock.current || disabled || dirty || !canEdit || !content || !form || !imageFile) return;
    const fileError = validateImageFile(imageFile);
    if (fileError) { setError(fileError); return; }
    lock.current = true; setBusy('上传并加入图片库'); setError(''); setMessage('');
    try {
      let asset = uploadedAsset.current?.file === imageFile ? uploadedAsset.current : null;
      if (!asset) {
        const result = await uploadImageAsset(imageFile);
        asset = { file: imageFile, ...result };
        uploadedAsset.current = asset; setHasUploadedAsset(true);
      }
      await aiContentApi.action(contentID, 'attach_image', content.version, {
        url: asset.url, key: asset.key, source: imageSource, prompt: form.image_prompt.trim(), library_only: true,
      });
      uploadedAsset.current = null; setHasUploadedAsset(false); setImageFile(null);
      if (imageFileInput.current) imageFileInput.current.value = '';
      await load().catch(err => setError(`图片已加入图库，但刷新失败：${errorMessage(err)}。请刷新查看，不要重复上传。`));
      setMessage('上传成功，已加入图片库，尚未选为封面。此步骤不修改封面、版本、审核或排期；请在图片库选择“选择为封面”，届时才会更新版本并要求重新审核。');
    } catch (err) {
      setError(`${errorMessage(err)}；图片未确认加入图库。${uploadedAsset.current ? '已保留本次上传的文件地址；重试“上传并加入图片库”仅重试关联，不会重复上传该文件到R2。请先刷新核对图片库。' : '上传未确认成功，请检查网络与R2配置。'}`);
    } finally { lock.current = false; setBusy(''); }
  };

  const warnings = stringList(content?.warnings);
  const actionDisabled = disabled || dirty;
  const englishMissing = form ? missingEnglishFields(form) : [];
  const textConfigMissing = serviceConfig ? aiServiceConfigMissing(serviceConfig, 'text') : [];
  const imageConfigMissing = serviceConfig ? aiServiceConfigMissing(serviceConfig, 'image') : [];
  const approved = content?.status === 'approved' && content.reviewed_version === content.version && !!content.reviewed_by && missingEnglishFields(content).length === 0;
  const canEdit = !!content && !['published', 'archived', 'processing'].includes(content.status);
  const workflowStep = content && ['approved', 'scheduled', 'published'].includes(content.status) ? 5 : content?.status === 'pending_review' ? 4 : content?.status === 'imported' ? 1 : 2;

  return <div className="min-w-0 w-full max-w-7xl space-y-5 p-4 [overflow-wrap:anywhere] sm:p-6 lg:p-8 [&_input]:min-w-0 [&_textarea]:min-w-0 [&_textarea]:text-base lg:[&_textarea]:text-sm [&_select]:text-base lg:[&_select]:text-sm">
    <div className="flex flex-wrap items-center justify-between gap-4"><div className="flex min-w-0 w-full flex-wrap items-center gap-2 sm:w-auto sm:flex-1 sm:gap-4"><Link to="/admin/news"><Button className="h-auto min-h-10 max-w-full whitespace-normal" variant="ghost" size="sm"><ArrowLeft className="w-4 h-4 mr-2" />返回新闻管理</Button></Link><Link to="/admin/ai-content"><Button className="h-auto min-h-10 max-w-full whitespace-normal" variant="ghost" size="sm">返回运营中心</Button></Link><h1 className="min-w-0 w-full text-2xl font-bold text-industrial-dark sm:w-auto sm:text-3xl">AI素材详情 #{id}</h1></div><Button className="h-auto min-h-10 max-w-full whitespace-normal" variant="outline" disabled={disabled || configLoading} onClick={refresh}><RefreshCw className="w-4 h-4 mr-2" />刷新</Button></div>
    {error && <div role="alert" className="flex min-w-0 gap-2 p-4 rounded-lg bg-red-50 text-red-600"><AlertCircle className="w-5 h-5 shrink-0" />{error}</div>}
    {message && <div role="status" className="p-4 rounded-lg bg-green-50 text-green-700">{message}</div>}
    {loading && <p className="text-center py-8 text-secondary">加载中…</p>}
    {!loading && !detail && <p className="text-secondary">未能读取素材，请检查错误信息并重试。</p>}
    {detail && content && form && <>
      <AIWorkflowSteps currentStep={workflowStep} />
      <div id="ai-content-save-bar" role="region" aria-label="内容保存与解锁" className="sticky top-[calc(4rem_+_env(safe-area-inset-top)_+_0.5rem)] z-20 flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border bg-white p-3 shadow-md lg:top-2">
        <p className="min-w-0 text-sm sm:flex-1" role="status">{dirty ? '有未保存修改：先保存即可解锁AI、上传和审核操作。' : '内容已保存；AI操作仍需配置完成、明确确认，发布仍需人工审核。'}</p>
        <div className="flex min-w-0 flex-wrap gap-2"><Button form="ai-content-edit-form" type="submit" disabled={disabled || !dirty || !canEdit} className="h-auto min-h-10 max-w-full whitespace-normal gap-2"><Save className="w-4 h-4" />{busy === '保存' ? '保存中…' : '保存内容（重新审核）'}</Button>{dirty && <Button type="button" variant="outline" disabled={disabled || !canEdit} onClick={discardChanges} className="h-auto min-h-10 max-w-full whitespace-normal">放弃未保存修改</Button>}</div>
      </div>
      <Card className="min-w-0 border-none shadow-sm"><CardContent className="min-w-0 space-y-3 p-4 sm:p-6">
        <div className="flex flex-wrap items-center gap-3"><span className="rounded-full bg-blue-50 text-blue-700 px-3 py-1 text-sm">{AI_STATUSES[content.status] || content.status}</span><span className="text-sm">当前版本 v{content.version} · 审核版本 {content.reviewed_version ?? '无'}</span>{content.news_id && <span className="text-sm">已关联新闻 #{content.news_id}</span>}<span className="text-sm text-secondary">更新：{beijingTime(content.updated_at)}（北京时间）</span></div>
        <p className="text-sm text-secondary" aria-live="polite">{configMessage}</p>
        <div className="flex flex-wrap gap-3"><Button className="h-auto min-h-10 max-w-full whitespace-normal" asChild variant="outline"><Link to="/admin/ai-content?tab=settings" aria-label="配置AI图片服务" title="配置文字与图片AI">配置文字与图片AI</Link></Button><Button className="h-auto min-h-10 max-w-full whitespace-normal" variant="outline" disabled={!!busy || configLoading} onClick={refreshAIConfig}>刷新AI配置</Button>{content.status === 'published' && <Button className="h-auto min-h-10 max-w-full whitespace-normal" disabled={actionDisabled} onClick={() => void runAction('withdraw')}>撤回并编辑</Button>}<Button variant="outline" className="h-auto min-h-10 max-w-full whitespace-normal text-red-600" disabled={actionDisabled || content.status === 'archived'} onClick={() => void runAction('delete', { acknowledge_delete: true })}>删除文章（保留原件）</Button></div>
        <details className="text-sm text-secondary"><summary className="cursor-pointer font-medium">配置诊断与使用说明</summary><p className="mt-2">管理员须在Cloudflare Pages配置server-only密钥，并保存文本/图片各自的模型与服务根；本页不输入密钥。文本不依赖R2；火山引擎Seedream生图与手工上传需要R2。配置项齐全不代表调用成功，以接口实际结果为准。刷新AI配置仅GET，不丢失未保存的Prompt；不影响手工编辑或本地生成提示词。AI调用可能收费，不会自动生成或直接发布。</p></details>
        {!canEdit && <p className="text-amber-800 text-sm">{content.status === 'published' ? '先“撤回并编辑”，文章从两站暂时下架；修改后重新审核。删除仍保留原件与记录。' : content.status === 'processing' ? 'AI处理中，页面自动刷新。若任务长期未完成，可确认取消旧任务并恢复人工编辑，随后重新审核。' : '已归档素材只读，原件与历史记录保留。'}</p>}
        {content.status === 'processing' && <Button className="h-auto min-h-10 max-w-full whitespace-normal" type="button" variant="outline" aria-label="取消旧AI任务并恢复人工编辑" disabled={disabled || dirty} onClick={() => void recoverManualEditing()}>{busy === '恢复人工编辑' ? '恢复中…' : '取消旧AI任务并恢复人工编辑'}</Button>}
        {dirty && <p role="status" className="text-amber-800 bg-amber-50 rounded p-3 text-sm">有未保存修改，审核、AI操作与发布按钮已停用。请继续编辑并保存全部内容；保存后原审核失效、排期取消。</p>}
      </CardContent></Card>

      <section id="ai-step-material" aria-labelledby="ai-material-title" className="min-w-0 scroll-mt-6">
        <Card className="min-w-0 border-none shadow-sm"><CardHeader className="min-w-0 p-4 sm:p-6"><CardTitle id="ai-material-title" className="min-w-0 text-xl leading-snug sm:text-2xl">1. 原始素材</CardTitle><p className="text-sm text-secondary">先查看原文、核对来源；完成后到下一步整理中英文。原始Word仅鉴权访问，始终保留。</p></CardHeader><CardContent className="min-w-0 space-y-4 p-4 pt-0 sm:p-6 sm:pt-0">
          {detail.source ? <><div className="flex flex-wrap items-center justify-between gap-3"><div className="min-w-0 w-full sm:w-auto sm:flex-1"><p className="font-medium break-all">{detail.source.filename}</p><p className="text-xs text-secondary">来源 #{detail.source.id} · {beijingTime(detail.source.created_at)}</p></div><Button className="h-auto min-h-10 max-w-full whitespace-normal" variant="outline" disabled={disabled} onClick={() => void download()}><Download className="w-4 h-4 mr-2" />下载原始Word</Button></div><details><summary className="cursor-pointer text-sm font-medium">查看原文</summary><pre className="mt-3 max-h-96 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere] bg-gray-50 p-4 rounded text-sm">{detail.source.raw_text || '暂无解析原文'}</pre></details><details><summary className="cursor-pointer text-sm">查看原文件解析结构 / 哈希</summary><p className="text-xs text-secondary break-all mt-2">{detail.source.file_hash}</p><pre className="max-h-80 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere] text-xs mt-2">{showJSON(detail.source.parsed_json)}</pre></details></> : <p className="text-secondary">暂无来源文件记录；仍可核对并编辑现有工作稿。</p>}
        </CardContent></Card>
      </section>

      <form id="ai-content-edit-form" className="min-w-0 space-y-5" onSubmit={e => { e.preventDefault(); void save(); }}>
        <section id="ai-step-text" aria-labelledby="ai-text-title" className="min-w-0 scroll-mt-6">
          <Card className="min-w-0 border-none shadow-sm"><CardHeader className="min-w-0 p-4 sm:p-6"><CardTitle id="ai-text-title" className="min-w-0 text-xl leading-snug sm:text-2xl">2. 整理与翻译</CardTitle><p className="text-sm text-secondary">先整理并核对中英文、分类与SEO；全部保存后，再为文章配图。可全程手工编辑，无需调用AI。</p></CardHeader><CardContent className="min-w-0 space-y-4 p-4 pt-0 sm:p-6 sm:pt-0">
            <div className="flex flex-wrap gap-3"><Button type="button" className="h-auto min-h-10 max-w-full whitespace-normal" disabled={actionDisabled || !canEdit} onClick={() => void runAction('process')}>AI整理文章</Button><Button type="button" className="h-auto min-h-10 max-w-full whitespace-normal" variant="outline" disabled={actionDisabled || !canEdit || !form.title_zh.trim() || !form.content_zh.trim()} onClick={() => void runAction('translate')}>一键翻译英文</Button></div>
            <div role="note" aria-label="文字AI配置与按钮说明" className="min-w-0 space-y-2 rounded-lg bg-blue-50 p-3 text-sm">
              <p>{configLoading ? '正在读取文字服务配置…' : !serviceConfig ? '文字服务配置读取失败，请刷新AI配置；不会默认配置模型。' : textConfigMissing.length ? `文字服务尚缺：${textConfigMissing.join('、')}。请在运营配置点击火山引擎文本预设并保存；仅配置密钥还不够。` : '文字服务配置项已齐全，实际权限与结果以调用为准。'}</p>
              {dirty && <p className="text-amber-800">当前按钮因未保存修改暂停；请先点击上方固定保存栏，保存成功后再翻译。</p>}
              <div className="flex flex-wrap gap-2"><Button type="button" asChild size="sm" variant="outline" className="h-auto min-h-10 max-w-full whitespace-normal"><Link to="/admin/ai-content?tab=settings" target="_blank" rel="noopener noreferrer">打开文字配置（新窗口）</Link></Button><Button type="button" size="sm" variant="outline" className="h-auto min-h-10 max-w-full whitespace-normal" disabled={!!busy || configLoading} onClick={refreshAIConfig}>刷新文字服务配置</Button></div>
            </div>
            <p className="text-sm text-secondary">调用AI前须保存并确认可能收费，不会自动重试。AI整理会生成中英文；单独翻译仅替换英文。修改中文未同步改对应英文时，保存后旧英文失效；同一篇新闻审核发布后供中英文版读取。</p>
            <p role="status" className={`text-sm ${englishMissing.length ? 'text-amber-800' : 'text-green-700'}`}>{englishMissing.length ? `待补齐：${englishMissing.join('、')}。先保存中文；提交审核时将自动调用文本API翻译（可能收费），需明确确认。也可人工补齐英文，不调用AI。` : '英文标题、摘要和正文已填写；仍须人工核对翻译准确性。提交审核不会再次调用AI翻译。'}</p>
            <fieldset disabled={disabled || !canEdit} className="min-w-0 space-y-4">
              <legend className="sr-only">中英文标题、摘要、正文及SEO编辑</legend>
              <div className="grid min-w-0 grid-cols-1 gap-4 md:grid-cols-2">{([['title_zh', '中文标题'], ['title_en', '英文标题']] as const).map(([key, label]) => <label key={key} className="min-w-0 space-y-2"><span className="text-sm font-medium">{label}</span><Input aria-label={label} value={form[key]} onChange={e => setField(key, e.target.value)} /></label>)}</div>
              <label className="block space-y-2"><span className="text-sm font-medium">固定文章分类</span><select aria-label="固定文章分类" className="block w-full min-w-0 max-w-full md:w-80 h-10 px-3 rounded-md border border-input bg-background text-sm" value={form.category_zh} onChange={e => { const cat = AI_CATEGORIES.find(c => c.zh === e.target.value); if (cat) { setForm(old => old ? { ...old, category_zh: cat.zh, category_en: cat.en } : old); setAcknowledged(false); } }}>{!AI_CATEGORIES.some(cat => cat.zh === form.category_zh) && <option value={form.category_zh}>请选择有效分类（当前：{form.category_zh}）</option>}{AI_CATEGORIES.map(cat => <option value={cat.zh} key={cat.zh}>{cat.zh} / {cat.en}</option>)}</select></label>
              <div className="grid min-w-0 grid-cols-1 gap-4 md:grid-cols-2">{([['summary_zh', '中文摘要'], ['summary_en', '英文摘要']] as const).map(([key, label]) => <label key={key} className="min-w-0 space-y-2"><span className="text-sm font-medium">{label}</span><Textarea aria-label={label} value={form[key]} rows={3} onChange={e => setField(key, e.target.value)} /></label>)}</div>
              <div className="space-y-4 border-t pt-4"><h3 className="font-medium">文章正文</h3><p className="text-sm text-secondary">纯文本编辑，用空行分隔段落；中文与英文正文均可直接编辑，保存后须重新审核。</p>{([['content_zh', '中文正文'], ['content_en', '英文正文']] as const).map(([key, label]) => <label key={key} className="block space-y-2"><span className="text-sm font-medium">{label}</span><Textarea aria-label={label} value={form[key]} rows={12} className="font-mono text-sm" onChange={e => setField(key, e.target.value)} /></label>)}</div>
              <div className="space-y-4 border-t pt-4"><h3 className="font-medium">SEO信息</h3><div className="grid min-w-0 grid-cols-1 gap-4 md:grid-cols-2"><label className="min-w-0 space-y-2"><span className="text-sm font-medium">SEO标题</span><Input aria-label="SEO标题" value={form.seo_title} onChange={e => setField('seo_title', e.target.value)} /></label><label className="min-w-0 space-y-2"><span className="text-sm font-medium">SEO关键词（逗号分隔）</span><Input aria-label="SEO关键词（逗号分隔）" value={form.keywords} onChange={e => setField('keywords', e.target.value)} /></label></div><label className="block space-y-2"><span className="text-sm font-medium">SEO描述</span><Textarea aria-label="SEO描述" value={form.seo_description} rows={2} onChange={e => setField('seo_description', e.target.value)} /></label></div>
            </fieldset>
            {content.internal_links && <details className="text-sm"><summary className="cursor-pointer">建议内部链接</summary><pre className="whitespace-pre-wrap [overflow-wrap:anywhere] mt-2">{showJSON(content.internal_links)}</pre></details>}
            <p className="text-sm text-secondary">本段编辑与下一步Prompt、封面共用下方“保存内容（重新审核）”，一次保存全部表单。</p>
          </CardContent></Card>
        </section>

        <section id="ai-step-images" aria-labelledby="ai-images-title" className="min-w-0 scroll-mt-6">
          <Card className="min-w-0 border-none shadow-sm"><CardHeader className="min-w-0 p-4 sm:p-6"><CardTitle id="ai-images-title" className="min-w-0 text-xl leading-snug sm:text-2xl">3. 文章配图</CardTitle><p className="text-sm text-secondary">先核对并保存Prompt，再选择火山生图或普通上传；确认封面并保存全部修改后，进入人工审核。生成图片须标注“概念示意，非公司实拍”。</p></CardHeader><CardContent className="min-w-0 space-y-4 p-4 pt-0 sm:p-6 sm:pt-0">
            <fieldset disabled={disabled || !canEdit} className="min-w-0 space-y-4">
              <legend className="sr-only">配图Prompt与当前封面编辑</legend>
              <label className="block space-y-2"><span className="text-sm font-medium">图片生成Prompt</span><Textarea aria-label="图片生成Prompt" value={form.image_prompt} rows={6} onChange={e => setField('image_prompt', e.target.value)} placeholder="填写图片主题、风格、构图与禁止出现的元素" /></label>
              <div className="flex flex-wrap gap-3"><Button type="button" className="h-auto min-h-10 max-w-full whitespace-normal" variant="outline" onClick={generateLocalPrompt}>生成配图提示词</Button><Button type="button" className="h-auto min-h-10 max-w-full whitespace-normal" variant="outline" disabled={!form.image_prompt.trim()} onClick={() => void copyPrompt()}>复制Prompt</Button></div>
              <p className="text-sm text-secondary">提示词在本地生成与复制，不调用AI、不收费、不打开外部工具；请人工核对后先保存。</p>
              {content.image_suggestions && <details className="text-sm"><summary className="cursor-pointer">AI图片建议</summary><pre className="whitespace-pre-wrap [overflow-wrap:anywhere] mt-2">{showJSON(content.image_suggestions)}</pre></details>}
              <div className="min-w-0 space-y-2"><h3 className="font-medium">当前封面</h3>{form.image ? <><img src={form.image} alt="当前文章封面" className="aspect-[3/2] w-full max-w-md rounded-lg object-cover" /><Button type="button" className="h-auto min-h-10 max-w-full whitespace-normal" variant="outline" onClick={() => setField('image', '')}>清空封面</Button><p className="text-xs text-secondary">清空后须保存并重新审核；新封面从图片库选择，不支持任意外部URL。</p></> : <p className="text-sm text-secondary">暂无封面，请使用火山API生成，或上传到图片库后选择。</p>}</div>
            </fieldset>

            <section aria-label="火山引擎Seedream生图" className="min-w-0 space-y-3 rounded-lg border p-3 sm:p-4">
              <h3 className="font-medium">火山引擎Seedream生图</h3>
              <div role="note" aria-label="图片AI配置与按钮说明" className="min-w-0 space-y-2 rounded-lg bg-blue-50 p-3 text-sm">
                <p>{configLoading ? '正在读取图片服务配置…' : !serviceConfig ? '图片服务配置读取失败，请刷新AI配置。' : imageConfigMissing.length ? `图片服务尚缺：${imageConfigMissing.join('、')}。请在运营配置填入火山引擎Seedream预设并保存。` : serviceConfig.image_adapter !== 'volcengine' ? '历史图片配置尚未切换；请填入火山引擎Seedream预设并保存。' : '图片服务配置项已齐全，实际权限与结果以调用为准。'}</p>
                {dirty && <p className="text-amber-800">生图按钮因未保存的Prompt或文章修改暂停；先点击固定栏“保存内容（重新审核）”，保存成功即可解锁。未保存时不会偷偷调用收费API。</p>}
                <div className="flex flex-wrap gap-2"><Button type="button" asChild size="sm" variant="outline" className="h-auto min-h-10 max-w-full whitespace-normal"><Link to="/admin/ai-content?tab=settings" target="_blank" rel="noopener noreferrer">打开图片配置（新窗口）</Link></Button><Button type="button" size="sm" variant="outline" className="h-auto min-h-10 max-w-full whitespace-normal" disabled={!!busy || configLoading} onClick={refreshAIConfig}>刷新图片服务配置</Button></div>
              </div>
              <p className="text-sm text-secondary">按已保存Prompt生成单张图片，临时链接立即下载并转存R2。不会发送原始Word、参考图片或开启图层拆分；透明背景须选择PNG。</p>
              <p className="text-sm text-amber-800">每次生成都须确认可能收费；生成后自动设为封面、更新版本，原审核失效、排期取消，不会自动重试。失败、超时或网络中断时计费与结果可能未知，先核对图片库、任务记录及服务商账单，再确认新生成。</p>
              <Button type="button" className="h-auto min-h-10 max-w-full whitespace-normal" variant="outline" disabled={actionDisabled || !canEdit || !form.image_prompt.trim()} onClick={() => void runAction('image', { prompt: form.image_prompt.trim() })}>{detail.images.length ? '重新生成图片' : '生成图片'}</Button>
              <p className="text-xs text-secondary">先保存全部修改；在运营配置选择火山引擎Seedream预设并配置服务端图片密钥。服务端校验实际配置，未配置不会假成功，也不阻止普通上传。</p>
            </section>

            <section aria-label="普通手工上传" className="min-w-0 space-y-3 rounded-lg border p-3 sm:p-4">
              <h3 className="font-medium">普通手工上传</h3>
              <p className="text-sm text-secondary">仅支持PNG、JPG/JPEG、WebP，最大5MB。须核实图片版权、真实性与企业事实；来源标记不代表事实已确认。</p>
              <fieldset disabled={disabled || !canEdit} className="min-w-0 space-y-3"><legend className="sr-only">普通上传文件与来源</legend>
                <div className="grid min-w-0 grid-cols-1 gap-3 md:grid-cols-2"><label className="min-w-0 space-y-2"><span className="text-sm font-medium">上传配图文件</span><Input ref={imageFileInput} type="file" aria-label="上传配图文件" accept="image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp" disabled={actionDisabled} onChange={e => chooseImageFile(e.target.files?.[0] || null)} className="h-auto min-h-10 max-w-full" /></label><label className="min-w-0 space-y-2"><span className="text-sm font-medium">配图来源</span><select aria-label="配图来源" value={imageSource} disabled={actionDisabled} onChange={e => setImageSource(e.target.value as ManualImageSource)} className="block h-auto min-h-10 w-full min-w-0 max-w-full rounded-md border border-input bg-background px-3 py-2"><option value="manual_upload">普通手工上传（需核实版权与真实性）</option></select></label></div>
                {imageFile && <p className="text-sm [overflow-wrap:anywhere]">已选择：{imageFile.name}</p>}
                {hasUploadedAsset && <p role="status" className="text-sm text-amber-800">本文件已上传，地址已保留；再次点击只重试图库关联。变更文件会清除缓存。</p>}
                <Button type="button" className="h-auto min-h-10 max-w-full whitespace-normal" disabled={actionDisabled || !imageFile} onClick={() => void uploadToLibrary()}>{busy === '上传并加入图片库' ? '上传并关联中…' : '上传并加入图片库'}</Button>
              </fieldset>
              <p className="text-xs text-secondary">先保存全部修改再上传。加入图库不设封面、不改审核或排期；选择为封面时才更新版本，并取消原审核与排期。</p>
            </section>

            <section aria-label="文章图片库" className="min-w-0 space-y-3 border-t pt-4"><h3 className="font-medium">图片库</h3>
              {detail.images.length === 0 ? <p className="text-sm text-secondary">图片库暂无记录，可使用火山生图或普通上传加入图片。</p> : <div className="grid min-w-0 grid-cols-1 gap-4 min-[375px]:grid-cols-2 xl:grid-cols-4">{detail.images.map(image => <div key={image.id} className="min-w-0 border rounded-lg p-3 space-y-2"><img src={image.url} alt={`图库配图 #${image.id}`} className="h-32 w-full object-cover rounded" /><p className="text-xs text-secondary">来源：{imageSourceLabel(image.source)}</p><p className="text-xs text-secondary">模型：{imageModelLabel(image.model)}</p>{image.uploaded_by && <p className="text-xs text-secondary">上传人：{image.uploaded_by}</p>}<p className="text-xs text-secondary">{beijingTime(image.created_at)}</p><details className="text-sm"><summary className="cursor-pointer">查看图片Prompt</summary><p className="mt-2 whitespace-pre-wrap [overflow-wrap:anywhere]">{image.prompt || '未记录Prompt'}</p></details><Button type="button" className="h-auto min-h-10 max-w-full whitespace-normal" size="sm" variant="outline" disabled={actionDisabled || !canEdit || image.url === content.image} onClick={() => void runAction('attach_image', { image_id: image.id })}>{image.url === content.image ? '当前封面' : '选择为封面'}</Button></div>)}</div>}
            </section>
            <div className="min-w-0 space-y-2 border-t pt-4"><p className="text-sm text-secondary">一次保存全部中英文、正文、SEO、Prompt及封面修改；请使用上方固定保存栏，保存后必须重新审核。</p><a href="#ai-content-save-bar" className="text-sm text-primary underline">返回保存与解锁操作栏</a></div>
          </CardContent></Card>
        </section>
      </form>

      <section id="ai-step-review" aria-labelledby="ai-review-title" className="min-w-0 scroll-mt-6">
        <Card className="min-w-0 border-none shadow-sm"><CardHeader className="min-w-0 p-4 sm:p-6"><CardTitle id="ai-review-title" className="min-w-0 text-xl leading-snug sm:text-2xl">4. 人工审核</CardTitle><p className="text-sm text-secondary">先保存全部修改，核实中英文、企业事实、封面及警告；通过当前版本审核后，再排期或发布。</p></CardHeader><CardContent className="min-w-0 space-y-4 p-4 pt-0 sm:p-6 sm:pt-0">
          <div className="bg-amber-50 text-amber-800 rounded p-4 text-sm"><p className="font-medium">以下警告和内容须由人工确认，不能以AI输出替代事实核实。</p>{warnings.length ? <ul className="list-disc pl-5 mt-2 space-y-1">{warnings.map((warning, i) => <li key={i} className="whitespace-pre-wrap [overflow-wrap:anywhere]">{warning}</li>)}</ul> : <p className="mt-2">服务器未返回警告，仍需核对中英文内容、企业事实和图片。</p>}</div>
          <p className="text-sm text-secondary">缺少英文时，提交审核须另行确认调用翻译API（可能收费）；人工补齐并保存完整英文后，提交审核不调用AI。</p>
          <Textarea aria-label="审核意见" value={note} disabled={disabled} onChange={e => setNote(e.target.value)} placeholder="审核意见（退回时必填）" rows={3} />
          <label className="flex min-w-0 items-start gap-2 text-sm"><input type="checkbox" checked={acknowledged} disabled={actionDisabled || content.status !== 'pending_review'} onChange={e => setAcknowledged(e.target.checked)} className="mt-1 shrink-0" />我已人工核对当前版本全文、企业事实、图片及全部警告，明确确认可通过审核。</label>
          <div className="flex flex-wrap gap-3"><Button className="h-auto min-h-10 max-w-full whitespace-normal" disabled={actionDisabled || !['imported', 'draft', 'failed'].includes(content.status)} onClick={() => void runAction('submit_review')}>提交审核</Button><Button className="h-auto min-h-10 max-w-full whitespace-normal" disabled={actionDisabled || content.status !== 'pending_review' || !acknowledged} onClick={() => void runAction('approve', { note: note.trim(), acknowledge_warnings: true })}>审核通过</Button><Button className="h-auto min-h-10 max-w-full whitespace-normal" variant="outline" disabled={actionDisabled || content.status !== 'pending_review' || !note.trim()} onClick={() => void runAction('reject', { note: note.trim() })}>退回修改</Button></div>
        </CardContent></Card>
      </section>

      <section id="ai-step-publish" aria-labelledby="ai-publish-title" className="min-w-0 scroll-mt-6">
        <Card className="min-w-0 border-none shadow-sm"><CardHeader className="min-w-0 p-4 sm:p-6"><CardTitle id="ai-publish-title" className="min-w-0 text-xl leading-snug sm:text-2xl">5. 排期发布</CardTitle><p className="text-sm text-secondary">先确认当前版本审核有效，再选择排期或立即发布；完成后查看中英文官网及下方历史记录。</p></CardHeader><CardContent className="min-w-0 space-y-4 p-4 pt-0 sm:p-6 sm:pt-0">
          <p className="text-sm text-secondary">仅当前版本审核有效的已审核素材可排期或立即发布。时间输入与展示固定为Asia/Shanghai，发送UTC ISO时间给服务端。</p>
          <p className={`text-sm ${scheduleConfig?.enabled ? 'text-green-700' : 'text-amber-800'}`}>{scheduleConfig ? scheduleConfig.enabled ? '定时调度已启用；已审核且到期的排期稿由Cron发布。' : '定时调度已关闭，Cron不会发布排期稿；请先在运营配置启用，或对已审核稿手动立即发布。' : '排期配置未能读取，无法确认Cron开关；请在运营中心检查。'}</p>
          {content.status === 'published' && <div className="rounded-lg bg-amber-50 p-4 space-y-3"><p className="text-sm text-amber-800">撤回修改会从.com与.cn两站暂时下架，修改后必须重新审核。不会直接销毁原始文件与发布记录。</p><Button className="h-auto min-h-10 max-w-full whitespace-normal" variant="outline" disabled={actionDisabled} onClick={() => void runAction('withdraw')}>已发布 · 撤回修改</Button></div>}
          {content.status === 'published' && content.news_id && <div className="flex flex-wrap gap-3"><Button className="h-auto min-h-10 max-w-full whitespace-normal" asChild variant="outline"><a href={`/news/${content.news_id}?lang=zh`} target="_blank" rel="noopener noreferrer">查看中文版</a></Button><Button className="h-auto min-h-10 max-w-full whitespace-normal" asChild variant="outline"><a href={`/news/${content.news_id}?lang=en`} target="_blank" rel="noopener noreferrer">查看英文版</a></Button></div>}
          {content.scheduled_at && <p className="font-medium">当前排期：{beijingTime(content.scheduled_at)}（北京时间）</p>}
          <div className="flex min-w-0 flex-wrap items-end gap-3"><label className="min-w-0 w-full max-w-sm space-y-2 sm:flex-1"><span className="block text-sm">发布时间（北京时间）</span><Input className="min-w-0 max-w-full appearance-none [&::-webkit-date-and-time-value]:min-w-0 [&::-webkit-date-and-time-value]:text-left [&::-webkit-datetime-edit]:p-0" type="datetime-local" value={scheduledAt} disabled={actionDisabled || !approved} onChange={e => setScheduledAt(e.target.value)} /></label><Button className="h-auto min-h-10 max-w-full whitespace-normal" disabled={actionDisabled || !approved || !scheduledAt} onClick={schedule}>确认排期</Button><Button className="h-auto min-h-10 max-w-full whitespace-normal" variant="outline" disabled={actionDisabled || !['scheduled', 'failed'].includes(content.status)} onClick={() => void runAction('cancel_schedule')}>取消排期</Button><Button className="h-auto min-h-10 max-w-full whitespace-normal" disabled={actionDisabled || !approved} onClick={() => void runAction('publish_now')}>已审核 · 立即发布</Button></div>
          <div className="flex flex-wrap items-center gap-2"><span className="text-sm text-secondary">建议下一周（按已保存配置）：</span>{scheduleConfig ? nextWeekSuggestions(new Date(), scheduleConfig).map(value => <Button className="h-auto min-h-10 max-w-full whitespace-normal" key={value} size="sm" variant="outline" disabled={actionDisabled || !approved} onClick={() => setScheduledAt(value)}>{`周${['日', '一', '二', '三', '四', '五', '六'][new Date(`${value.slice(0, 10)}T00:00:00Z`).getUTCDay()]}`} {value.replace('T', ' ')}</Button>) : <span className="text-sm text-secondary">请先成功读取配置</span>}</div>
          <div className="flex flex-wrap gap-3 border-t pt-4"><Button className="h-auto min-h-10 max-w-full whitespace-normal" variant="outline" disabled={actionDisabled || content.status !== 'failed'} onClick={() => void runAction('retry')}>失败 · 手动重试</Button><Button className="h-auto min-h-10 max-w-full whitespace-normal" variant="outline" disabled={actionDisabled || ['published', 'archived', 'processing'].includes(content.status)} onClick={() => void runAction('archive')}>归档素材（保留记录）</Button>{busy && <p role="status" className="text-sm text-secondary self-center">{busy}中，请勿重复操作…</p>}</div>
        </CardContent></Card>
      </section>

      <details className="min-w-0 rounded-lg border bg-white p-4 sm:p-6"><summary className="cursor-pointer text-base font-semibold">历史记录（AI任务、版本、审核、排期与发布日志）</summary><p className="my-3 text-sm text-secondary">原始记录始终保留。生成失败或结果未知时，先展开核对任务与图片库，不要直接重复付费生成。</p>
      <div className="grid min-w-0 grid-cols-1 gap-6 xl:grid-cols-2">
        <Card className="min-w-0 border-none shadow-sm"><CardHeader className="min-w-0 p-4 sm:p-6"><CardTitle className="min-w-0 text-xl leading-snug sm:text-2xl">AI任务与版本记录</CardTitle></CardHeader><CardContent className="min-w-0 p-4 pt-0 sm:p-6 sm:pt-0">{detail.tasks.length === 0 ? <p className="text-secondary">暂无AI任务</p> : <div className="divide-y">{detail.tasks.map(task => <div key={task.id} className="py-3 space-y-2 text-sm"><p className="font-medium">#{task.id} · {task.type} · {task.status} · {task.model || '未指定模型'}</p><p className="text-xs text-secondary">{beijingTime(task.created_at)} → {beijingTime(task.completed_at)}</p>{task.error && <p className="text-red-600 whitespace-pre-wrap [overflow-wrap:anywhere]">{task.error}</p>}<details><summary className="cursor-pointer">输入版本 / 输出快照</summary><pre className="mt-2 bg-gray-50 p-2 rounded max-h-80 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere] text-xs">{showJSON(task.input_snapshot)}</pre><pre className="mt-2 bg-gray-50 p-2 rounded max-h-80 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere] text-xs">{showJSON(task.output_snapshot)}</pre></details></div>)}</div>}</CardContent></Card>
        <Card className="min-w-0 border-none shadow-sm"><CardHeader className="min-w-0 p-4 sm:p-6"><CardTitle className="min-w-0 text-xl leading-snug sm:text-2xl">人工审核记录</CardTitle></CardHeader><CardContent className="min-w-0 p-4 pt-0 sm:p-6 sm:pt-0">{detail.reviews.length === 0 ? <p className="text-secondary">暂无审核记录</p> : <div className="divide-y">{detail.reviews.map(review => <div key={review.id} className="py-3 text-sm space-y-2"><p className="font-medium">#{review.id} · {review.decision} · v{review.version}</p><p className="text-xs text-secondary">审核人：{review.reviewer || '服务端记录'} · {beijingTime(review.created_at)}</p><p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{review.note || '无附加意见'}</p></div>)}</div>}</CardContent></Card>
        <Card className="min-w-0 border-none shadow-sm"><CardHeader className="min-w-0 p-4 sm:p-6"><CardTitle className="min-w-0 text-xl leading-snug sm:text-2xl">排期与重试历史</CardTitle></CardHeader><CardContent className="min-w-0 p-4 pt-0 sm:p-6 sm:pt-0">{detail.schedules.length === 0 ? <p className="text-secondary">暂无排期</p> : <div className="divide-y">{detail.schedules.map(record => <div key={record.id} className="py-3 text-sm space-y-2"><p className="font-medium">#{record.id} · {record.status} · {beijingTime(record.scheduled_at)}（北京时间）</p><p>尝试 {record.attempts} 次 · 下次重试 {beijingTime(record.next_retry_at)}</p>{record.last_error && <p className="text-red-600 whitespace-pre-wrap">{record.last_error}</p>}</div>)}</div>}</CardContent></Card>
        <Card className="min-w-0 border-none shadow-sm"><CardHeader className="min-w-0 p-4 sm:p-6"><CardTitle className="min-w-0 text-xl leading-snug sm:text-2xl">素材发布日志</CardTitle></CardHeader><CardContent className="min-w-0 p-4 pt-0 sm:p-6 sm:pt-0">{detail.logs.length === 0 ? <p className="text-secondary">暂无发布日志</p> : <div className="divide-y">{detail.logs.map(log => <div key={log.id} className="py-3 text-sm space-y-2"><p className="font-medium">{AI_STATUSES[log.status as AIStatus] || log.status} · 尝试 {log.attempt ?? '—'}</p><p className="text-xs text-secondary">{beijingTime(log.created_at)}（北京时间）</p><p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{log.message}</p></div>)}</div>}</CardContent></Card>
      </div>
      </details>
    </>}
  </div>;
}
