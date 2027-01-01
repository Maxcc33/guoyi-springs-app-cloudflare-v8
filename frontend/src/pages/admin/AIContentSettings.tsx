import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { aiContentApi, AIConfig, AIFact, errorMessage, beijingTime } from '@/lib/aiContentApi';
import { applyVolcengineImagePreset, setImageBackground, setImageFormat, VOLCENGINE_IMAGE_SIZES } from '@/lib/aiImageProviders';
import { applyVolcengineTextPreset, aiServiceConfigMissing, aiServiceEndpoint, AI_CONFIG_COMPLETE_MESSAGE, VOLCENGINE_QUICK_START_URL } from '@/lib/aiServiceProviders';

const configFormID = 'ai-service-config';
const selectClass = 'block h-10 w-full min-w-0 max-w-full rounded-md border border-input bg-background px-3';
const buttonClass = 'h-auto min-h-10 max-w-full whitespace-normal';
const legacyImageMessage = '历史图片服务配置尚未切换，请填入火山预设并保存';

export default function AIContentSettings() {
  const [facts, setFacts] = useState<AIFact[]>([]);
  const [factsLoading, setFactsLoading] = useState(true);
  const [factsError, setFactsError] = useState('');
  const [statement, setStatement] = useState('');
  const [editing, setEditing] = useState<number | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [factsBusy, setFactsBusy] = useState(false);
  const factLock = useRef(false);
  const factsRequestID = useRef(0);
  const [config, setConfig] = useState<AIConfig | null>(null);
  const [configLoading, setConfigLoading] = useState(true);
  const [configError, setConfigError] = useState('');
  const [configBusy, setConfigBusy] = useState(false);
  const configLock = useRef(false);
  const configRequestID = useRef(0);
  const [savedConfig, setSavedConfig] = useState('');
  const [configVerified, setConfigVerified] = useState(false);
  const [message, setMessage] = useState('');
  const configDirty = config !== null && JSON.stringify(config) !== savedConfig;
  const textMissing = config ? aiServiceConfigMissing(config, 'text', configDirty) : [];
  const imageMissing = config ? aiServiceConfigMissing(config, 'image', configDirty) : [];
  const legacyImages = config !== null && config.image_adapter !== 'volcengine';
  const legacyImageOptions = config !== null && config.image_adapter === 'volcengine' && (
    (config.image_size !== undefined && !(VOLCENGINE_IMAGE_SIZES as readonly string[]).includes(config.image_size)) ||
    (config.image_format !== undefined && !['jpeg', 'png'].includes(config.image_format))
  );
  const configDisabled = configBusy || configLoading;

  const loadFacts = useCallback(async () => {
    const request = ++factsRequestID.current;
    setFactsLoading(true); setFactsError('');
    try {
      const loaded = await aiContentApi.facts();
      if (request === factsRequestID.current) setFacts(loaded.list);
    } catch (error) { if (request === factsRequestID.current) setFactsError(errorMessage(error)); }
    finally { if (request === factsRequestID.current) setFactsLoading(false); }
  }, []);
  const loadConfig = useCallback(async () => {
    const request = ++configRequestID.current;
    setConfigLoading(true); setConfigError('');
    setConfigVerified(false);
    try {
      const loaded = await aiContentApi.config();
      if (request !== configRequestID.current) return null;
      // Only the existing schedule fallback is supplied. Never migrate an image provider on read.
      const normalized = { ...loaded, schedule: loaded.schedule || { weekdays: [1, 3, 5], time: '09:00', timezone: 'Asia/Shanghai', enabled: false } };
      setConfig(normalized); setSavedConfig(JSON.stringify(normalized)); setConfigVerified(true);
      return normalized;
    } catch (error) { if (request === configRequestID.current) setConfigError(errorMessage(error)); return null; }
    finally { if (request === configRequestID.current) setConfigLoading(false); }
  }, []);
  useEffect(() => {
    void loadFacts(); void loadConfig();
    return () => { configRequestID.current++; factsRequestID.current++; };
  }, [loadFacts, loadConfig]);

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
    if (configLock.current || configLoading || !config) return;
    if (!config.schedule.weekdays.length) { setConfigError('请至少选择一个每周排期日'); return; }
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(config.schedule.time)) { setConfigError('请输入有效时间（HH:mm）'); return; }
    for (const url of [config.text_base_url, config.image_base_url]) {
      if (url) {
        try { const parsed = new URL(url); if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash) throw new Error(); }
        catch { setConfigError('服务地址须为公网HTTPS地址，且不含账号、密码、查询参数或密钥'); return; }
      }
    }
    configLock.current = true; setConfigBusy(true); setConfigError(''); setMessage('');
    try {
      const submitted = { ...config, schedule: { ...config.schedule, timezone: 'Asia/Shanghai' } };
      await aiContentApi.saveConfig(submitted);
      setConfig(submitted); setSavedConfig(JSON.stringify(submitted)); setConfigVerified(false);
      const loaded = await loadConfig();
      if (!loaded) {
        setMessage('非密钥配置已保存，但重新读取配置失败，尚不能确认服务配置状态；请刷新重试。未调用API。');
      } else {
        const gaps = [
          ...aiServiceConfigMissing(loaded, 'text').map(item => `文本：${item}`),
          ...aiServiceConfigMissing(loaded, 'image').map(item => `图片：${item}`),
          ...(loaded.image_adapter !== 'volcengine' ? [legacyImageMessage] : []),
          ...(loaded.image_adapter === 'volcengine' && ((loaded.image_size !== undefined && !(VOLCENGINE_IMAGE_SIZES as readonly string[]).includes(loaded.image_size)) || (loaded.image_format !== undefined && !['jpeg', 'png'].includes(loaded.image_format))) ? ['图片：历史输出参数待切换为火山支持的选项'] : []),
          ...(loaded.r2_configured === false ? ['图片存储：R2绑定或R2_PUBLIC_URL'] : []),
        ];
        setMessage(gaps.length ? `非密钥配置已保存，但尚缺：${gaps.join('；')}。仍可手工编辑；图片上传需R2。未调用API，实际可用性以生成结果为准。` : '非密钥配置已保存；每篇文章仍需人工审核后排期。');
      }
    }
    catch (error) { setConfigError(errorMessage(error)); }
    finally { configLock.current = false; setConfigBusy(false); }
  };
  const updateConfig = (key: 'text_model' | 'image_model' | 'text_base_url' | 'image_base_url', value: string) => {
    setConfig(old => old ? { ...old, [key]: value } : old); setMessage('');
  };
  const refreshConfig = () => {
    if (configLock.current || configLoading) return;
    if (configDirty && !window.confirm('刷新将丢弃尚未保存的配置，是否继续？')) return;
    setMessage(''); void loadConfig();
  };
  const applyVolcengineTextsPreset = () => {
    if (configLock.current || configBusy || configLoading) return;
    setConfig(old => old ? applyVolcengineTextPreset(old) : old);
    setMessage('已预填火山引擎文本配置，尚未保存/未调用API；图片配置、排期与企业事实均未修改。请管理员在Cloudflare Pages配置AI_TEXT_API_KEY，并确认模型服务已开通及Key所属项目有权限。');
  };
  const applyVolcengineServicesPreset = () => {
    if (configLock.current || configBusy || configLoading) return;
    setConfig(old => old ? applyVolcengineImagePreset(applyVolcengineTextPreset(old)) : old);
    setMessage('已预填火山引擎文本与图片配置，尚未保存/未调用API；排期与企业事实未修改。请管理员在Cloudflare Pages分别配置AI_TEXT_API_KEY和AI_IMAGE_API_KEY，再保存非密钥配置；预填不代表鉴权或模型可用。');
  };
  const applyVolcengineImagesPreset = () => {
    if (configLock.current || configBusy || configLoading) return;
    setConfig(old => old ? applyVolcengineImagePreset(old) : old);
    setMessage('已预填火山引擎图片配置，尚未保存/未调用API；文本配置、排期与企业事实均未修改。模型doubao-seedream-5-5-261028为用户指定，可改为当前账号支持的model或ep-id。请管理员在服务端配置火山AI_IMAGE_API_KEY，再保存配置。');
  };

  return <div className="min-w-0 w-full space-y-6 [overflow-wrap:anywhere] [&_input]:min-w-0 [&_textarea]:min-w-0 [&_textarea]:text-base lg:[&_textarea]:text-sm [&_select]:text-base lg:[&_select]:text-sm">
    <p className="text-sm text-secondary">首次使用按顺序配置：火山AI服务 → 已核实企业事实 → 每周排期。事实单独保存；服务与排期共用一份非密钥配置。</p>
    <div className="sticky top-[calc(4rem_+_env(safe-area-inset-top)_+_0.5rem)] z-20 flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-lg border bg-background/95 p-3 shadow-sm backdrop-blur sm:p-4 lg:top-2"><p className="min-w-0 flex-1 text-sm text-secondary">预填后必须点击保存；此按钮同时保存服务与排期，企业事实仍需单独确认保存。</p><Button form={configFormID} className={buttonClass} type="submit" disabled={configDisabled}>{configBusy ? '保存中…' : '保存非密钥配置'}</Button></div>
    {message && <p role="status" className="rounded-lg p-4 bg-blue-50 text-blue-800">{message}</p>}
    {configError && <p role="alert" className="rounded-lg bg-red-50 p-3 text-red-600">{configError}</p>}
    {configDirty && <p role="status" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">配置已修改，尚未保存/未调用API。请使用上方固定栏“保存非密钥配置”同时保存服务与排期；保存事实不会保存这些改动。缺项结合当前输入提示，服务端Secret状态以保存后重新读取为准。</p>}
    {!configLoading && config && !configVerified && <p role="status" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">配置读取失败，当前显示上次配置或本地输入，尚不能确认服务配置状态；请刷新重试。</p>}

    <Card className="min-w-0 border-none shadow-sm"><CardHeader className="min-w-0 flex flex-row flex-wrap items-center justify-between gap-3 space-y-0 p-4 sm:p-6"><CardTitle className="min-w-0 w-full text-xl leading-snug sm:w-auto sm:flex-1 sm:text-2xl">1. 火山AI服务</CardTitle><Button type="button" className={buttonClass} variant="outline" disabled={configDisabled} onClick={refreshConfig}>刷新配置</Button></CardHeader><CardContent className="min-w-0 space-y-4 p-4 pt-0 sm:p-6 sm:pt-0">
      <p className="text-sm text-secondary">推荐先填入文字与图片组合预设，再核对模型权限并保存。仅保存非密钥选项；预填、保存和刷新均不会调用AI或产生生成费用。</p>
      <p className="text-sm text-amber-800">管理员在Cloudflare Pages配置服务端Secrets：AI_TEXT_API_KEY、AI_IMAGE_API_KEY。火山模型须开通服务并具备模型权限；文字与图片调用均可能收费，生成前须确认。</p>
      {configLoading ? <p>加载中…</p> : !config ? <p className="text-secondary">无法读取配置，请检查API并重试；不会以默认数据假装已配置。</p> : <form id={configFormID} className="space-y-5" onSubmit={e => { e.preventDefault(); void saveConfig(); }}>
        <fieldset disabled={configDisabled} className="min-w-0 space-y-5">
          <section aria-label="火山引擎文本与组合预设" className="min-w-0 space-y-3 rounded-lg border p-3 sm:p-4"><h3 className="font-medium">推荐：文字与图片组合预设</h3><Button type="button" className={buttonClass} onClick={applyVolcengineServicesPreset}>一键填入火山文本与图片预设</Button><p className="text-sm text-secondary">组合预设同时填入文字与Seedream图片配置，尚未保存/未调用API；不写入密钥，不修改排期与企业事实。预填不代表鉴权或模型可用。</p><details className="text-sm"><summary className="cursor-pointer font-medium">仅配置一个服务（保留另一项配置）</summary><div className="mt-3 flex flex-wrap gap-3"><Button type="button" variant="outline" className={buttonClass} onClick={applyVolcengineTextsPreset}>火山引擎文本预设</Button><Button type="button" variant="outline" className={buttonClass} onClick={applyVolcengineImagesPreset}>火山引擎Seedream预设</Button></div><p className="mt-2 text-secondary">文本预设只改文字模型与地址；图片预设只改图片配置。两者均需随后保存，不会自动调用API。</p></details></section>
          <div className="grid min-w-0 grid-cols-1 gap-4 md:grid-cols-2">
            <div className={`p-3 rounded-lg text-sm ${textMissing.length || configDirty || !configVerified ? 'bg-amber-50 text-amber-800' : 'bg-blue-50 text-blue-800'}`}>文本服务：{!configVerified ? '配置状态待重新读取确认' : textMissing.length ? `未配置：${textMissing.join('、')}` : configDirty ? '当前输入项已填，尚未保存；服务端配置待保存后刷新确认' : AI_CONFIG_COMPLETE_MESSAGE}</div>
            <div className={`p-3 rounded-lg text-sm ${imageMissing.length || legacyImages || legacyImageOptions || configDirty || !configVerified ? 'bg-amber-50 text-amber-800' : 'bg-blue-50 text-blue-800'}`}>图片服务：{!configVerified ? '配置状态待重新读取确认' : legacyImages ? legacyImageMessage : legacyImageOptions ? '历史图片输出参数尚未切换，请选择火山支持的分辨率与JPEG/PNG后保存；不自动填写模型。' : imageMissing.length ? `未配置：${imageMissing.join('、')}；仍可手动上传。` : configDirty ? '当前输入项已填，尚未保存；服务端配置待保存后刷新确认' : AI_CONFIG_COMPLETE_MESSAGE}{legacyImages && imageMissing.length > 0 && <p className="mt-1">缺项：{imageMissing.join('、')}；仍可手动上传。</p>}{legacyImageOptions && imageMissing.length > 0 && <p className="mt-1">缺项：{imageMissing.join('、')}</p>}</div>
            {config.r2_configured === false && <p className="text-sm text-amber-800 md:col-span-2">图片存储未完整配置：请检查Pages的R2绑定与R2_PUBLIC_URL。仍可手工编辑文字。</p>}
            <p className="rounded-lg bg-gray-50 p-3 text-sm md:col-span-2">原件加密：{config.source_configured === true ? '已配置' : config.source_configured === false ? '未配置，导入将返回503；请管理员配置CONTENT_SOURCE_ENCRYPTION_KEY' : '服务端未返回配置状态，以导入API真实结果为准'}</p>
          </div>
          <section aria-label="火山文本服务" className="min-w-0 space-y-3"><h3 className="font-medium">文字整理与翻译</h3><div className="grid min-w-0 grid-cols-1 gap-4 md:grid-cols-2">{([['text_base_url', '文本API地址'], ['text_model', '文本模型']] as const).map(([key, label]) => <label key={key} className="min-w-0 space-y-2"><span className="text-sm font-medium">{label}</span><Input aria-label={label} value={config[key] || ''} onChange={e => updateConfig(key, e.target.value)} placeholder={key.endsWith('url') ? 'https://…（不含密钥）' : '当前账号有权限的model或ep-id'} /></label>)}</div></section>
          <section aria-label="图片API适配与输出参数" className="min-w-0 space-y-3 rounded-lg border p-3 sm:p-4"><h3 className="font-medium">火山Seedream文章配图</h3><p aria-label="图片API适配模式" className="rounded-lg bg-gray-50 p-3 text-sm">图片API适配模式：{legacyImages ? '历史模式（待切换为火山Seedream）' : configDirty ? '火山引擎Seedream（有未保存改动）' : '火山引擎Seedream'}</p>
            {legacyImages ? <div role="status" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800"><p>{legacyImageMessage}。</p><p className="mt-1">历史值保留，不在本页展示旧服务地址和参数；仅修改文字或排期不会切换图片服务。可展开上方单项预设，只预填图片而保留文字配置。</p></div> : <>
              <div className="grid min-w-0 grid-cols-1 gap-4 md:grid-cols-2">{([['image_base_url', '图片API地址'], ['image_model', '图片模型']] as const).map(([key, label]) => <label key={key} className="min-w-0 space-y-2"><span className="text-sm font-medium">{label}</span><Input aria-label={label} value={config[key] || ''} onChange={e => updateConfig(key, e.target.value)} placeholder={key.endsWith('url') ? 'https://…（不含密钥）' : '当前账号有权限的图片model或ep-id'} /></label>)}</div>
              <div className="grid min-w-0 grid-cols-1 gap-4 md:grid-cols-2">
                <label className="min-w-0 space-y-2"><span className="text-sm font-medium">图片分辨率</span><select aria-label="图片分辨率" value={config.image_size || ''} onChange={e => { setConfig(old => old ? { ...old, image_size: e.target.value as AIConfig['image_size'] } : old); setMessage(''); }} className={selectClass}>{(!config.image_size || !(VOLCENGINE_IMAGE_SIZES as readonly string[]).includes(config.image_size)) && <option value={config.image_size || ''} disabled>{config.image_size ? '历史分辨率（待切换）' : '尚未设置（不自动填入）'}</option>}{VOLCENGINE_IMAGE_SIZES.map(size => <option key={size} value={size}>{size}{size === '2K' ? '（推荐）' : ''}</option>)}</select></label>
                <label className="min-w-0 space-y-2"><span className="text-sm font-medium">图片输出格式</span><select aria-label="图片输出格式" value={config.image_format || ''} onChange={e => { setConfig(old => old ? setImageFormat(old, e.target.value as NonNullable<AIConfig['image_format']>) : old); setMessage(''); }} className={selectClass}>{(!config.image_format || !['jpeg', 'png'].includes(config.image_format)) && <option value={config.image_format || ''} disabled>{config.image_format ? '历史格式（待切换为JPEG/PNG）' : '尚未设置（不自动填入）'}</option>}<option value="jpeg">JPEG（网站封面推荐）</option><option value="png">PNG</option></select></label>
                <label className="min-w-0 space-y-2"><span className="text-sm font-medium">图片背景</span><select aria-label="图片背景" value={config.image_background || ''} onChange={e => { setConfig(old => old ? setImageBackground(old, e.target.value as NonNullable<AIConfig['image_background']>) : old); setMessage(''); }} className={selectClass}>{!config.image_background && <option value="" disabled>尚未设置（不自动填入）</option>}<option value="auto">auto（由模型决定）</option><option value="opaque">opaque（不透明，推荐）</option><option value="transparent">transparent（透明，仅PNG）</option></select></label>
                <label className="flex min-w-0 items-start gap-2 text-sm md:self-center"><input aria-label="图片水印" type="checkbox" className="mt-1 shrink-0" checked={config.image_watermark ?? true} onChange={e => { setConfig(old => old ? { ...old, image_watermark: e.target.checked } : old); setMessage(''); }} />图片水印（默认开启，可按账号支持情况调整）</label>
              </div>
              <p className="text-sm text-secondary">透明背景仅支持PNG，选择transparent会切换为png，选择JPEG会恢复opaque背景。</p>
            </>}
            <p className="text-sm text-secondary">也可在文章详情使用本地配图提示词、上传已有图片，无需图片API密钥；生成和上传均需R2存储。API生成成功后转存R2并设为封面，须重新审核。</p>
          </section>
          <details className="min-w-0 rounded-lg border p-3 text-sm"><summary className="cursor-pointer font-medium">管理员配置位置、接口与官方指南</summary><div className="mt-3 space-y-3 text-secondary">
            <p>此页不输入密钥；不要在前端、VITE变量或服务地址中放入密钥。两项Secret分别用于文字与图片：Cloudflare控制台 → Workers &amp; Pages → 本Pages项目 → 设置 → 变量和机密，配置为server-only Secret。生产/预览环境分别核对，修改后按部署流程重新部署。</p>
            <p>火山模型需在方舟控制台开通服务，并确认Key所属项目、区域及模型权限；可使用当前账号有权限的model或ep-id。“配置项已齐全”不代表鉴权成功，不会发起收费诊断。切换图片服务前请管理员确认AI_IMAGE_API_KEY为火山密钥；只配置图片时AI_TEXT_API_KEY无需改变。</p>
            <p>文本预设：doubao-seed-2-2-turbo-261215；图片预设：doubao-seedream-5-5-261028（用户指定，不保证所有账号可用）。服务根为https://ark.cn-beijing.volces.com/api/v3。图片预设使用2K、JPEG、不透明背景、水印开启；只有点击预设才预填模型与参数。</p>
            <p>文本服务根：{config.text_base_url || '尚未填写'}；最终接口：{aiServiceEndpoint(config.text_base_url || '', 'text')}</p>
            {!legacyImages && <p>图片服务根：{config.image_base_url || '尚未填写'}；最终接口：{aiServiceEndpoint(config.image_base_url || '', 'image')}</p>}
            <p>地址只填写服务根，不追加/chat/completions或/images/generations。文本整理/翻译使用Chat API，不强迁Responses；火山文本请求由服务端使用thinking disabled与json_object。文本不依赖R2，图片生成与上传另需R2绑定和R2_PUBLIC_URL；不自动把文本模型用作图片模型。</p>
            <p>可以保存空模型/地址继续手工编辑与普通图片上传，不会默认启用任何模型；调用文字或图片API前仍需明确确认可能收费，失败或网络中断不会自动重试。</p>
            <p>仅文生图，不开启图层拆分，不传image参考输入。火山生成的URL有效期为24小时，后台在成功后自动转存R2，不直接使用临时外链封面。</p>
            <p>Word导入还需CONTENT_SOURCE_ENCRYPTION_KEY（32字节密钥，编码遵循部署说明）；原件加密保存，仅鉴权下载。这里不接受或回显任何密钥。</p>
            <div className="flex flex-wrap gap-3"><a className="inline-block max-w-full text-blue-700 underline [overflow-wrap:anywhere]" href={VOLCENGINE_QUICK_START_URL} target="_blank" rel="noopener noreferrer">火山引擎官方快速入门（quick-start）</a><a className="inline-block max-w-full text-blue-700 underline [overflow-wrap:anywhere]" href="https://docs.volcengine.com/docs/ark/image-generation-api" target="_blank" rel="noopener noreferrer">火山引擎官方图片生成文档</a></div>
          </div></details>
        </fieldset>
      </form>}
    </CardContent></Card>

    <Card className="min-w-0 border-none shadow-sm"><CardHeader className="min-w-0 flex flex-row flex-wrap items-center justify-between gap-3 space-y-0 p-4 sm:p-6"><CardTitle className="min-w-0 w-full text-xl leading-snug sm:w-auto sm:flex-1 sm:text-2xl">2. 企业事实库</CardTitle><Button type="button" className={buttonClass} variant="outline" disabled={factsLoading || factsBusy} onClick={() => void loadFacts()}>刷新事实</Button></CardHeader><CardContent className="min-w-0 space-y-4 p-4 pt-0 sm:p-6 sm:pt-0">
      <p className="text-sm text-secondary">仅录入经过您核实的陈述，旧网站宣传文案不会自动成为事实。新增与修改均须明确确认；删除即撤销确认。此卡片单独保存，不会提交服务与排期配置。</p>
      {factsError && <p role="alert" className="text-red-600">{factsError}</p>}
      {factsLoading ? <p>加载中…</p> : facts.length === 0 ? <p className="text-secondary">暂无已确认企业事实</p> : <div className="divide-y">{facts.map(fact => <div key={fact.id} className="py-3 flex flex-wrap items-start gap-3"><div className="min-w-0 w-full sm:w-auto sm:flex-1"><p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{fact.statement}</p><p className="text-xs text-secondary mt-1">#{fact.id} · {beijingTime(fact.created_at)}</p></div><Button type="button" className={buttonClass} variant="outline" disabled={factsBusy} onClick={() => { setEditing(fact.id); setStatement(fact.statement); setConfirmed(false); }}>编辑</Button><Button type="button" className={buttonClass} variant="outline" disabled={factsBusy} onClick={() => void deleteFact(fact)}>撤销确认</Button></div>)}</div>}
      <form id="ai-fact-form" className="border-t pt-4 space-y-3" onSubmit={e => { e.preventDefault(); void saveFact(); }}>
        <label className="block text-sm font-medium" htmlFor="ai-fact">{editing !== null ? `修改事实 #${editing}` : '新增企业事实'}</label>
        <Textarea id="ai-fact" value={statement} disabled={factsBusy} onChange={e => { setStatement(e.target.value); setConfirmed(false); }} placeholder="输入已经核实的企业事实，不填写未经证实的参数或承诺" rows={3} />
        <label className="flex min-w-0 items-start gap-2 text-sm"><input type="checkbox" checked={confirmed} disabled={factsBusy} onChange={e => setConfirmed(e.target.checked)} className="mt-1 shrink-0" />我已人工核实以上陈述，明确确认允许AI参考此事实。</label>
        <div className="flex flex-wrap gap-2"><Button className={buttonClass} type="submit" disabled={!confirmed || !statement.trim() || factsBusy || factsLoading}>{factsBusy ? '保存中…' : '确认并保存事实'}</Button>{editing !== null && <Button className={buttonClass} type="button" variant="outline" disabled={factsBusy} onClick={() => { setEditing(null); setStatement(''); setConfirmed(false); }}>取消编辑</Button>}</div>
      </form>
    </CardContent></Card>

    <Card className="min-w-0 border-none shadow-sm"><CardHeader className="min-w-0 p-4 sm:p-6"><CardTitle className="min-w-0 text-xl leading-snug sm:text-2xl">3. 每周排期</CardTitle></CardHeader><CardContent className="min-w-0 space-y-4 p-4 pt-0 sm:p-6 sm:pt-0">
      <p className="text-sm text-secondary">每周建议发布时间（Asia/Shanghai 北京时间）。初始为每周一、三、五09:00，可调整；此设置不是自动审核或自动创作开关。每篇文章需在详情页人工审核并明确排期。</p>
      {configLoading ? <p>加载中…</p> : !config ? <p className="text-secondary">请先刷新并读取服务与排期配置。</p> : <>
        <fieldset form={configFormID} disabled={configDisabled} className="min-w-0 space-y-4"><legend className="mb-3 text-sm font-medium">建议排期与发布调度</legend>
          <div className="flex flex-wrap gap-4">{['一', '二', '三', '四', '五', '六', '日'].map((day, index) => { const weekday = (index + 1) % 7; return <label key={day} className="flex gap-2 items-center text-sm"><input form={configFormID} type="checkbox" checked={config.schedule.weekdays.includes(weekday)} onChange={e => { setConfig(old => old ? { ...old, schedule: { ...old.schedule, weekdays: (e.target.checked ? [...old.schedule.weekdays, weekday] : old.schedule.weekdays.filter(d => d !== weekday)).sort((a, b) => a - b) } } : old); setMessage(''); }} />周{day}</label>; })}</div>
          <label className="flex min-w-0 flex-col items-start gap-2 text-sm sm:flex-row sm:items-center sm:gap-3">发布时间<Input form={configFormID} type="time" value={config.schedule.time} onChange={e => { setConfig(old => old ? { ...old, schedule: { ...old.schedule, time: e.target.value } } : old); setMessage(''); }} className="w-full sm:w-40 min-w-0 max-w-full appearance-none [&::-webkit-date-and-time-value]:min-w-0 [&::-webkit-date-and-time-value]:text-left [&::-webkit-datetime-edit]:p-0" /></label>
          <label className="flex min-w-0 items-start gap-2 text-sm"><input form={configFormID} className="mt-1 shrink-0" type="checkbox" checked={config.schedule.enabled} onChange={e => { setConfig(old => old ? { ...old, schedule: { ...old.schedule, enabled: e.target.checked } } : old); setMessage(''); }} />启用排期发布调度（只发布已有有效审核和排期的稿件）</label>
        </fieldset>
        <div className="border-t pt-4 space-y-3"><p className="text-sm text-secondary">请使用页面上方固定栏的“保存非密钥配置”按钮；此按钮同时保存AI服务与每周排期，企业事实仍需单独确认保存。</p>{configDirty && <p role="status" className="text-sm text-amber-800">服务或排期有未保存改动；尚未保存/未调用API。</p>}</div>
      </>}
    </CardContent></Card>
  </div>;
}
