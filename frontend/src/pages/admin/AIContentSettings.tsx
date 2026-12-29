import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { aiContentApi, AIConfig, AIFact, errorMessage, beijingTime } from '@/lib/aiContentApi';
import { applyVolcengineImagePreset, switchImageAdapter, setImageBackground, setImageFormat, OPENAI_IMAGE_SIZES, VOLCENGINE_IMAGE_SIZES } from '@/lib/aiImageProviders';

export default function AIContentSettings() {
  const [facts, setFacts] = useState<AIFact[]>([]);
  const [factsLoading, setFactsLoading] = useState(true);
  const [factsError, setFactsError] = useState('');
  const [statement, setStatement] = useState('');
  const [editing, setEditing] = useState<number | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [factsBusy, setFactsBusy] = useState(false);
  const factLock = useRef(false);
  const [config, setConfig] = useState<AIConfig | null>(null);
  const [configLoading, setConfigLoading] = useState(true);
  const [configError, setConfigError] = useState('');
  const [configBusy, setConfigBusy] = useState(false);
  const configLock = useRef(false);
  const [message, setMessage] = useState('');

  const loadFacts = useCallback(async () => {
    setFactsLoading(true); setFactsError('');
    try { setFacts((await aiContentApi.facts()).list); }
    catch (error) { setFactsError(errorMessage(error)); }
    finally { setFactsLoading(false); }
  }, []);
  const loadConfig = useCallback(async () => {
    setConfigLoading(true); setConfigError('');
    try {
      const loaded = await aiContentApi.config();
      setConfig({ ...loaded, schedule: loaded.schedule || { weekdays: [1, 3, 5], time: '09:00', timezone: 'Asia/Shanghai', enabled: false } });
    } catch (error) { setConfigError(errorMessage(error)); }
    finally { setConfigLoading(false); }
  }, []);
  useEffect(() => { void loadFacts(); void loadConfig(); }, [loadFacts, loadConfig]);

  const saveFact = async () => {
    if (factLock.current || !confirmed || !statement.trim()) return;
    if (!window.confirm(`确认该陈述已经人工核实并可作为AI引用的企业事实？\n\n${statement.trim()}`)) return;
    factLock.current = true; setFactsBusy(true); setFactsError(''); setMessage('');
    try {
      if (editing !== null) await aiContentApi.updateFact(editing, statement.trim());
      else await aiContentApi.createFact(statement.trim());
      setStatement(''); setEditing(null); setConfirmed(false); setMessage('企业事实已确认保存。'); await loadFacts();
    } catch (error) { setFactsError(errorMessage(error)); }
    finally { factLock.current = false; setFactsBusy(false); }
  };
  const deleteFact = async (fact: AIFact) => {
    if (factLock.current || !window.confirm(`确认撤销此企业事实？之后AI不应再将其作为已确认依据。\n\n${fact.statement}`)) return;
    factLock.current = true; setFactsBusy(true); setFactsError(''); setMessage('');
    try {
      await aiContentApi.deleteFact(fact.id);
      if (editing === fact.id) { setEditing(null); setStatement(''); setConfirmed(false); }
      setMessage('已撤销企业事实确认。'); await loadFacts();
    } catch (error) { setFactsError(errorMessage(error)); }
    finally { factLock.current = false; setFactsBusy(false); }
  };
  const saveConfig = async () => {
    if (configLock.current || !config) return;
    if (!config.schedule.weekdays.length) { setConfigError('请至少选择一个每周排期日'); return; }
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(config.schedule.time)) { setConfigError('请输入有效时间（HH:mm）'); return; }
    for (const url of [config.text_base_url, config.image_base_url]) {
      if (url) {
        try { const parsed = new URL(url); if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash) throw new Error(); }
        catch { setConfigError('服务地址须为公网HTTPS地址，且不含账号、密码、查询参数或密钥'); return; }
      }
    }
    configLock.current = true; setConfigBusy(true); setConfigError(''); setMessage('');
    try { await aiContentApi.saveConfig({ ...config, schedule: { ...config.schedule, timezone: 'Asia/Shanghai' } }); setMessage('非密钥配置已保存；每篇文章仍需人工审核后排期。'); await loadConfig(); }
    catch (error) { setConfigError(errorMessage(error)); }
    finally { configLock.current = false; setConfigBusy(false); }
  };
  const updateConfig = (key: 'text_model' | 'image_model' | 'text_base_url' | 'image_base_url', value: string) => setConfig(old => old ? { ...old, [key]: value } : old);

  const applyVolcengineImagesPreset = () => {
    if (configLock.current || configBusy) return;
    setConfig(old => old ? applyVolcengineImagePreset(old) : old);
    setMessage('已预填火山引擎图片配置，尚未保存或调用API；文本配置、排期与企业事实均未修改。模型doubao-seedream-5-5-261028为用户指定，可改为当前账号支持的model或ep-id。请先由管理员在服务端将AI_IMAGE_API_KEY中的旧OpenAI密钥替换为火山密钥，再保存配置。');
  };

  const applyOpenAIImagesPreset = () => {
    if (configLock.current || configBusy) return;
    // Keep both models unchanged: only the account owner knows supported image models.
    setConfig(old => old ? { ...old, image_adapter: 'openai', image_base_url: 'https://api.openai.com/v1', image_size: '1536x1024', image_quality: 'medium', image_format: 'jpeg', image_background: 'auto' } : old);
    setMessage('已填入OpenAI Images地址、适配模式与推荐横向输出参数，尚未保存。未替换已有模型（包括Seedream名称）；请自行填写当前OpenAI API账号实际支持的图片模型并保存。');
  };

  return <div className="min-w-0 w-full space-y-6 [overflow-wrap:anywhere] [&_input]:min-w-0 [&_textarea]:min-w-0 [&_textarea]:text-base lg:[&_textarea]:text-sm [&_select]:text-base lg:[&_select]:text-sm">
    {message && <p role="status" className="rounded-lg p-4 bg-green-50 text-green-700">{message}</p>}
    <Card className="min-w-0 border-none shadow-sm"><CardHeader className="min-w-0 flex flex-row flex-wrap items-center justify-between gap-3 space-y-0 p-4 sm:p-6"><CardTitle className="min-w-0 w-full text-xl leading-snug sm:w-auto sm:flex-1 sm:text-2xl">企业事实库</CardTitle><Button className="h-auto min-h-10 max-w-full whitespace-normal" variant="outline" disabled={factsLoading || factsBusy} onClick={() => void loadFacts()}>刷新</Button></CardHeader><CardContent className="min-w-0 space-y-4 p-4 pt-0 sm:p-6 sm:pt-0">
      <p className="text-sm text-secondary">仅录入经过您核实的陈述，旧网站宣传文案不会自动成为事实。新增与修改均须明确确认；删除即撤销确认。</p>
      {factsError && <p role="alert" className="text-red-600">{factsError}</p>}
      {factsLoading ? <p>加载中…</p> : facts.length === 0 ? <p className="text-secondary">暂无已确认企业事实</p> : <div className="divide-y">{facts.map(fact => <div key={fact.id} className="py-3 flex flex-wrap items-start gap-3"><div className="min-w-0 w-full sm:w-auto sm:flex-1"><p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{fact.statement}</p><p className="text-xs text-secondary mt-1">#{fact.id} · {beijingTime(fact.created_at)}</p></div><Button className="h-auto min-h-10 max-w-full whitespace-normal" variant="outline" disabled={factsBusy} onClick={() => { setEditing(fact.id); setStatement(fact.statement); setConfirmed(false); }}>编辑</Button><Button className="h-auto min-h-10 max-w-full whitespace-normal" variant="outline" disabled={factsBusy} onClick={() => void deleteFact(fact)}>撤销确认</Button></div>)}</div>}
      <form className="border-t pt-4 space-y-3" onSubmit={e => { e.preventDefault(); void saveFact(); }}>
        <label className="block text-sm font-medium" htmlFor="ai-fact">{editing !== null ? `修改事实 #${editing}` : '新增企业事实'}</label>
        <Textarea id="ai-fact" value={statement} disabled={factsBusy} onChange={e => { setStatement(e.target.value); setConfirmed(false); }} placeholder="输入已经核实的企业事实，不填写未经证实的参数或承诺" rows={3} />
        <label className="flex min-w-0 items-start gap-2 text-sm"><input type="checkbox" checked={confirmed} disabled={factsBusy} onChange={e => setConfirmed(e.target.checked)} className="mt-1 shrink-0" />我已人工核实以上陈述，明确确认允许AI参考此事实。</label>
        <div className="flex flex-wrap gap-2"><Button className="h-auto min-h-10 max-w-full whitespace-normal" type="submit" disabled={!confirmed || !statement.trim() || factsBusy || factsLoading}>{factsBusy ? '保存中…' : '确认并保存事实'}</Button>{editing !== null && <Button className="h-auto min-h-10 max-w-full whitespace-normal" type="button" variant="outline" disabled={factsBusy} onClick={() => { setEditing(null); setStatement(''); setConfirmed(false); }}>取消编辑</Button>}</div>
      </form>
    </CardContent></Card>
    <Card className="min-w-0 border-none shadow-sm"><CardHeader className="min-w-0 flex flex-row flex-wrap items-center justify-between gap-3 space-y-0 p-4 sm:p-6"><CardTitle className="min-w-0 w-full text-xl leading-snug sm:w-auto sm:flex-1 sm:text-2xl">AI服务与每周排期配置</CardTitle><Button className="h-auto min-h-10 max-w-full whitespace-normal" variant="outline" disabled={configLoading || configBusy} onClick={() => void loadConfig()}>刷新</Button></CardHeader><CardContent className="min-w-0 space-y-4 p-4 pt-0 sm:p-6 sm:pt-0">
      <p className="text-sm text-secondary">此页仅保存非密钥选项。请由管理员在Cloudflare Pages设置server-only secrets：AI_TEXT_API_KEY、AI_IMAGE_API_KEY，不要在前端、VITE变量或服务地址中放入密钥。文本与图片模型独立填写，模型不默认写死。</p>
      <div className="rounded-lg border p-3 space-y-2 text-sm"><p className="font-medium">两种配图方式都支持，无需关闭另一种</p><p>ChatGPT网页 / App手工生成、下载后上传：在文章详情使用本地“生成配图提示词”，无需图片API Key，上传需要R2存储。火山引擎Seedream / OpenAI Images / 兼容图片API后台生成：在本页独立配置，服务端使用AI_IMAGE_API_KEY。</p><p className="text-amber-800">ChatGPT会员不替代API Key；API调用单独收费，图片生成前需明确确认，失败或网络中断不会自动重试。</p><a className="inline-block max-w-full text-blue-700 underline [overflow-wrap:anywhere]" href="https://developers.openai.com/api/docs/guides/image-generation" target="_blank" rel="noopener noreferrer">OpenAI官方图片生成文档</a></div>
      <p className="text-sm text-secondary">Word导入还需CONTENT_SOURCE_ENCRYPTION_KEY（32字节密钥，编码遵循部署说明）；原件加密保存，仅鉴权下载。这里不接受或回显任何密钥。</p>
      {configError && <p role="alert" className="text-red-600">{configError}</p>}
      {configLoading ? <p>加载中…</p> : !config ? <p className="text-secondary">无法读取配置，请检查API并重试；不会以默认数据假装已配置。</p> : <form className="space-y-5" onSubmit={e => { e.preventDefault(); void saveConfig(); }}>
        <div className="grid min-w-0 grid-cols-1 gap-4 md:grid-cols-2">
          <div className={`p-3 rounded-lg text-sm ${config.text_configured ? 'bg-green-50 text-green-700' : 'bg-amber-50 text-amber-800'}`}>文本服务：{config.text_configured ? '已配置' : '未配置 / 暂不可用（调用将显示503）'}</div>
          <div className={`p-3 rounded-lg text-sm ${config.image_configured ? 'bg-green-50 text-green-700' : 'bg-amber-50 text-amber-800'}`}>图片服务：{config.image_configured ? '配置项已齐全（实际可用性以生成结果为准）' : `未配置：${config.image_config_missing?.join('、') || '请检查服务端密钥、图片模型与图片API地址'}；仍可手动上传。`}</div>
          <p className="text-sm text-secondary md:col-span-2">API生图：保存图片Prompt后点击“生成图片”，成功图片保存到R2并自动设为封面，必须重新审核。图片服务须支持 /images/generations；只支持聊天的文本模型或API地址不能代替图片服务。不自动把文本模型用作图片模型。</p>
          {config.r2_configured === false && <p className="text-sm text-amber-800 md:col-span-2">图片存储未完整配置：请检查Pages的R2绑定与R2_PUBLIC_URL。</p>}
          <div className="p-3 rounded-lg bg-gray-50 text-sm md:col-span-2">原件加密：{config.source_configured === true ? '已配置' : config.source_configured === false ? '未配置，导入将返回503' : '服务端未返回配置状态，以导入API真实结果为准'}</div>
          {([['text_base_url', '文本API地址'], ['text_model', '文本模型'], ['image_base_url', '图片API地址'], ['image_model', '图片模型']] as const).map(([key, label]) => <label key={key} className="min-w-0 space-y-2"><span className="text-sm font-medium">{label}</span><Input aria-label={label} value={config[key] || ''} disabled={configBusy} onChange={e => updateConfig(key, e.target.value)} placeholder={key.endsWith('url') ? 'https://…（不含密钥）' : key === 'image_model' ? '当前API账号实际支持的图片模型名称' : '填入服务支持的模型名称'} /></label>)}
        </div>
        <section aria-label="图片API适配与输出参数" className="min-w-0 space-y-3 rounded-lg border p-3 sm:p-4">
          <div className="flex flex-wrap items-center gap-3"><h3 className="min-w-0 font-medium">图片API适配与输出参数</h3><Button type="button" variant="outline" className="h-auto min-h-10 max-w-full whitespace-normal" disabled={configBusy} onClick={applyVolcengineImagesPreset}>火山引擎Seedream预设</Button><Button type="button" variant="outline" className="h-auto min-h-10 max-w-full whitespace-normal" disabled={configBusy} onClick={applyOpenAIImagesPreset}>OpenAI Images预设</Button></div>
          <p className="text-sm text-secondary">所有预设仅预填图片配置，不自动保存、不调用API，也不修改文本模型/地址、排期或企业事实。OpenAI预设保留已有图片模型（Seedream名称也不会自动替换），重置为横向尺寸、中等质量、jpeg和auto背景；请自行填写OpenAI账号支持的模型。OpenAI官方模式使用固定地址https://api.openai.com/v1。</p>
          <div className="min-w-0 space-y-2 rounded-lg bg-gray-50 p-3 text-sm"><p>火山预设使用https://ark.cn-beijing.volces.com/api/v3、2K、jpeg、不透明背景，默认开启水印。模型doubao-seedream-5-5-261028为用户指定，不保证所有账号可用，可改为当前账号支持的model或ep-id。</p><p>切换火山前，请管理员在服务端将AI_IMAGE_API_KEY中的旧OpenAI密钥替换为火山密钥；此页不接收或回显任何key，AI_TEXT_API_KEY无需改变。</p><p>仅文生图，不开启图层拆分，不传image参考输入。火山生成的URL有效期为24小时，后台会在生成成功后自动转存R2，并用R2图片作为封面，不直接使用临时外链封面。</p><a className="inline-block max-w-full text-blue-700 underline [overflow-wrap:anywhere]" href="https://docs.volcengine.com/docs/ark/image-generation-api" target="_blank" rel="noopener noreferrer">火山引擎官方图片生成文档</a></div>
          <div className="grid min-w-0 grid-cols-1 gap-4 md:grid-cols-2">
            <label className="min-w-0 space-y-2"><span className="text-sm font-medium">图片API适配模式</span><select aria-label="图片API适配模式" value={config.image_adapter || 'compatible'} disabled={configBusy} onChange={e => setConfig(old => old ? switchImageAdapter(old, e.target.value as NonNullable<AIConfig['image_adapter']>) : old)} className="block h-10 w-full min-w-0 max-w-full rounded-md border border-input bg-background px-3"><option value="compatible">兼容模式（第三方旧服务）</option><option value="openai">OpenAI Images（官方API）</option><option value="volcengine">火山引擎Seedream</option></select></label>
            <label className="min-w-0 space-y-2"><span className="text-sm font-medium">图片尺寸</span><select aria-label="图片尺寸" value={config.image_size || (config.image_adapter === 'volcengine' ? '2K' : 'auto')} disabled={configBusy || !['openai', 'volcengine'].includes(config.image_adapter || '')} onChange={e => setConfig(old => old ? { ...old, image_size: e.target.value as AIConfig['image_size'] } : old)} className="block h-10 w-full min-w-0 max-w-full rounded-md border border-input bg-background px-3">{config.image_adapter === 'volcengine' ? VOLCENGINE_IMAGE_SIZES.map(size => <option key={size} value={size}>{size}{size === '2K' ? '（推荐）' : ''}</option>) : OPENAI_IMAGE_SIZES.map(size => <option key={size} value={size}>{({ auto: 'auto（由模型决定）', '1536x1024': '1536×1024（横向封面推荐）', '1024x1024': '1024×1024（方形）', '1024x1536': '1024×1536（竖向）' })[size]}</option>)}</select></label>
            <label className="min-w-0 space-y-2"><span className="text-sm font-medium">图片质量</span><select aria-label="图片质量" value={config.image_quality || 'auto'} disabled={configBusy || config.image_adapter !== 'openai'} onChange={e => setConfig(old => old ? { ...old, image_quality: e.target.value as AIConfig['image_quality'] } : old)} className="block h-10 w-full min-w-0 max-w-full rounded-md border border-input bg-background px-3"><option value="auto">auto（由模型决定）</option><option value="low">low（低）</option><option value="medium">medium（中，推荐）</option><option value="high">high（高）</option></select></label>
            <label className="min-w-0 space-y-2"><span className="text-sm font-medium">图片输出格式</span><select aria-label="图片输出格式" value={config.image_format || (config.image_adapter === 'volcengine' ? 'jpeg' : 'png')} disabled={configBusy || !['openai', 'volcengine'].includes(config.image_adapter || '')} onChange={e => setConfig(old => old ? setImageFormat(old, e.target.value as NonNullable<AIConfig['image_format']>) : old)} className="block h-10 w-full min-w-0 max-w-full rounded-md border border-input bg-background px-3"><option value="jpeg">jpeg（网站封面推荐）</option><option value="png">png</option>{config.image_adapter !== 'volcengine' && <option value="webp">webp</option>}</select></label>
            {config.image_adapter === 'volcengine' && <><label className="min-w-0 space-y-2"><span className="text-sm font-medium">图片背景</span><select aria-label="图片背景" value={config.image_background || 'opaque'} disabled={configBusy} onChange={e => setConfig(old => old ? setImageBackground(old, e.target.value as NonNullable<AIConfig['image_background']>) : old)} className="block h-10 w-full min-w-0 max-w-full rounded-md border border-input bg-background px-3"><option value="auto">auto（由模型决定）</option><option value="opaque">opaque（不透明，推荐）</option><option value="transparent">transparent（透明，仅PNG）</option></select></label><label className="flex min-w-0 items-start gap-2 text-sm md:self-center"><input aria-label="图片水印" type="checkbox" className="mt-1 shrink-0" checked={config.image_watermark ?? true} disabled={configBusy} onChange={e => setConfig(old => old ? { ...old, image_watermark: e.target.checked } : old)} />图片水印（默认开启，可按账号支持情况调整）</label><p className="text-sm text-secondary md:col-span-2">火山模式不发送图片质量参数；透明背景仅支持PNG，选择transparent会切换为png，选择jpeg会恢复opaque背景。</p></>}
          </div>
          <p className="text-sm text-secondary">兼容模式默认不发送尺寸、质量、格式额外参数，保持第三方原有请求兼容；切换模式不自动替换模型，也不影响ChatGPT手工通道。</p>
        </section>
        <div className="border-t pt-4 space-y-3"><h3 className="font-medium">每周建议发布时间（Asia/Shanghai 北京时间）</h3><p className="text-sm text-secondary">初始为每周一、三、五09:00，可调整；此设置不是自动审核或自动创作开关。每篇文章需在详情页人工审核并明确排期。</p>
          <div className="flex flex-wrap gap-4">{['一', '二', '三', '四', '五', '六', '日'].map((day, index) => { const weekday = (index + 1) % 7; return <label key={day} className="flex gap-2 items-center text-sm"><input type="checkbox" disabled={configBusy} checked={config.schedule.weekdays.includes(weekday)} onChange={e => setConfig(old => old ? { ...old, schedule: { ...old.schedule, weekdays: (e.target.checked ? [...old.schedule.weekdays, weekday] : old.schedule.weekdays.filter(d => d !== weekday)).sort((a, b) => a - b) } } : old)} />周{day}</label>; })}</div>
          <label className="flex min-w-0 flex-col items-start gap-2 text-sm sm:flex-row sm:items-center sm:gap-3">发布时间<Input type="time" value={config.schedule.time} disabled={configBusy} onChange={e => setConfig(old => old ? { ...old, schedule: { ...old.schedule, time: e.target.value } } : old)} className="w-full sm:w-40 min-w-0 max-w-full appearance-none [&::-webkit-date-and-time-value]:min-w-0 [&::-webkit-date-and-time-value]:text-left [&::-webkit-datetime-edit]:p-0" /></label>
          <label className="flex min-w-0 items-start gap-2 text-sm"><input className="mt-1 shrink-0" type="checkbox" checked={config.schedule.enabled} disabled={configBusy} onChange={e => setConfig(old => old ? { ...old, schedule: { ...old.schedule, enabled: e.target.checked } } : old)} />启用排期发布调度（只发布已有有效审核和排期的稿件）</label>
        </div><Button className="h-auto min-h-10 max-w-full whitespace-normal" type="submit" disabled={configBusy}>{configBusy ? '保存中…' : '保存非密钥配置'}</Button>
      </form>}
    </CardContent></Card>
  </div>;
}
