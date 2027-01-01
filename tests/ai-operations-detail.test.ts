import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import ts from 'typescript';

const source = readFileSync(new URL('../frontend/src/pages/admin/AIContentEdit.tsx', import.meta.url), 'utf8');
const ast = ts.createSourceFile('AIContentEdit.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const nodes: ts.Node[] = [];
const collect = (node: ts.Node) => { nodes.push(node); ts.forEachChild(node, collect); };
collect(ast);
const openings = nodes.filter((node): node is ts.JsxOpeningElement | ts.JsxSelfClosingElement => ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node));
const attribute = (node: ts.JsxOpeningElement | ts.JsxSelfClosingElement, name: string) => {
  const attr = node.attributes.properties.find(prop => ts.isJsxAttribute(prop) && prop.name.getText(ast) === name);
  if (!attr || !ts.isJsxAttribute(attr) || !attr.initializer) return undefined;
  return ts.isStringLiteral(attr.initializer) ? attr.initializer.text : attr.initializer.getText(ast);
};
const tag = (node: ts.JsxOpeningElement | ts.JsxSelfClosingElement) => node.tagName.getText(ast);
const inForm = (node: ts.Node) => {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (ts.isJsxElement(parent) && parent.openingElement.tagName.getText(ast) === 'form') return true;
  }
  return false;
};
const stepSource = (id: string, next?: string) => {
  const start = source.indexOf(`<section id="ai-step-${id}"`);
  const end = next ? source.indexOf(`<section id="ai-step-${next}"`) : source.indexOf('历史记录（AI任务');
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return source.slice(start, end);
};
const functionSource = (start: string, end: string) => source.slice(source.indexOf(start), source.indexOf(end));

describe('AI operations detail: five-step UI-only workflow', () => {
  it('uses the shared clickable navigation and exact DOM/visual step order', () => {
    expect(source).toContain("import AIWorkflowSteps from '@/components/admin/AIWorkflowSteps'");
    expect(source).toContain('<AIWorkflowSteps currentStep={workflowStep} />');
    const steps = openings.filter(node => tag(node) === 'section' && /^ai-step-(material|text|images|review|publish)$/.test(attribute(node, 'id') || ''));
    expect(steps.map(node => attribute(node, 'id'))).toEqual(['ai-step-material', 'ai-step-text', 'ai-step-images', 'ai-step-review', 'ai-step-publish']);
    expect(openings.filter(node => attribute(node, 'id')?.startsWith('ai-step-'))).toHaveLength(5);
    for (const [index, label] of ['原始素材', '整理与翻译', '文章配图', '人工审核', '排期发布'].entries()) expect(source).toContain(`>${index + 1}. ${label}</CardTitle>`);
    expect(source).not.toMatch(/(?:order-\d|flex-row-reverse|grid-flow-col)/);
  });

  it('moves authenticated source Word/raw text before text editing, keeping parsing details folded', () => {
    const material = stepSource('material', 'text');
    for (const text of ['下载原始Word', 'detail.source.raw_text', 'detail.source.file_hash', 'detail.source.parsed_json', '查看原文', '查看原文件解析结构 / 哈希']) expect(material).toContain(text);
    expect(material).not.toMatch(/<details[^>]*\bopen(?:[\s=>])/);
    expect(source).toContain('aiContentApi.downloadSource(detail.source.id, detail.source.filename)');
  });

  it('puts explicit text AI actions ahead of all bilingual, body, category and SEO fields', () => {
    const text = stepSource('text', 'images');
    for (const action of ['process', 'translate']) expect(text.indexOf(`runAction('${action}')`)).toBeLessThan(text.indexOf('<fieldset'));
    for (const field of ['title_zh', 'title_en', 'summary_zh', 'summary_en', 'content_zh', 'content_en', 'category_zh', 'category_en', 'seo_title', 'seo_description', 'keywords']) expect(text).toContain(field);
    expect(text).toContain('AI_CATEGORIES.map');
    expect(text).not.toMatch(/<details[^>]*>[\s\S]*?aria-label="(?:中文正文|英文正文)"/);
    expect(text).toContain('可全程手工编辑，无需调用AI');
  });

  it('consolidates prompt, cover, Seedream, ordinary upload and historical image library into step three', () => {
    const images = stepSource('images', 'review');
    for (const text of ['图片生成Prompt', '生成配图提示词', '复制Prompt', '当前文章封面', '火山引擎Seedream生图', '普通手工上传', '上传配图文件', '配图来源', 'detail.images.map', 'imageSourceLabel(image.source)', 'imageModelLabel(image.model)', '{ image_id: image.id }']) expect(images).toContain(text);
    expect(source).not.toMatch(/chatgpt|openai|通道[一二123]|兼容图片服务/i);
    expect(source).toContain("useState<ManualImageSource>('manual_upload')");
    expect(source).toContain("setImageSource('manual_upload')");
    const sourceSelect = openings.find(node => tag(node) === 'select' && attribute(node, 'aria-label') === '配图来源')!;
    const options = sourceSelect.parent.getText(ast);
    expect(options.match(/<option\b/g)).toHaveLength(1);
    expect(options).toContain('value="manual_upload"');
    expect(images).toContain('概念示意，非公司实拍');
  });

  it('has a single complete-form save; every other in-form button is explicitly non-submitting', () => {
    expect(openings.filter(node => tag(node) === 'form')).toHaveLength(1);
    const buttons = openings.filter(node => tag(node) === 'Button' && inForm(node));
    const saves = openings.filter(node => tag(node) === 'Button' && attribute(node, 'type') === 'submit');
    expect(saves).toHaveLength(1);
    expect(inForm(saves[0])).toBe(false);
    expect(attribute(saves[0], 'form')).toBe('ai-content-edit-form');
    expect(attribute(openings.find(node => tag(node) === 'form')!, 'id')).toBe('ai-content-edit-form');
    for (const button of buttons) expect(attribute(button, 'type')).toBe('button');
    expect(source).toContain('top-[calc(4rem_+_env(safe-area-inset-top)_+_0.5rem)]');
    expect(source).toContain('lg:top-2');
    expect(source).toContain('有未保存修改：先保存即可解锁AI');
    const generation = buttons.find(node => attribute(node, 'onClick')?.includes("runAction('image'"))!;
    expect(attribute(generation, 'type')).toBe('button');
    for (let parent = generation.parent; parent; parent = parent.parent) {
      if (ts.isJsxElement(parent)) expect(parent.openingElement.tagName.getText(ast)).not.toBe('fieldset');
    }
    expect(source).toContain('一次保存全部中英文、正文、SEO、Prompt及封面修改');
    expect(source).toContain("'保存内容（重新审核）'");
    expect(source).toContain('const actionDisabled = disabled || dirty');
    for (const fieldset of openings.filter(node => tag(node) === 'fieldset')) expect(attribute(fieldset, 'disabled')).toBe('{disabled || !canEdit}');
  });

  it('keeps local prompt/copy offline and config refresh GET-only without resetting article fields', () => {
    const local = functionSource('const generateLocalPrompt', 'const chooseImageFile');
    expect(local).toContain('buildImagePrompt');
    expect(local).toContain('navigator.clipboard.writeText(form.image_prompt)');
    expect(local).not.toMatch(/aiContentApi|fetch\(|window.open|location\./);
    expect(local).toContain('未调用AI、未收费');
    expect(local).toContain('复制失败：请在仍然可见的');
    const configRefresh = functionSource('const refreshAIConfig', 'const download');
    expect(configRefresh).toContain('void loadConfig()');
    expect(configRefresh).not.toMatch(/\bload\(|setForm|runAction/);
    expect(source).toContain('const request = ++configRequestID.current');
    expect(source).toContain('request !== configRequestID.current');
    expect(source).toContain('文本AI未配置：');
    expect(source).toContain('文本AI：${AI_CONFIG_COMPLETE_MESSAGE}');
    expect(source).toContain('<p className="text-sm text-secondary" aria-live="polite">{configMessage}</p>');
    expect(source).toContain('配置诊断与使用说明');
    expect(openings.filter(node => tag(node) === 'details').every(node => attribute(node, 'open') === undefined)).toBe(true);
  });

  it('preserves race guards, paid confirmation, upload cache/idempotency and current-version review restrictions', () => {
    for (const text of [
      'const lock = useRef(false)', 'const requestID = useRef(0)', 'request !== requestID.current',
      'return cancelRequests', 'dirty || disabled', 'if (lock.current || !content || dirty || loading) return',
      '取消旧AI任务并恢复人工编辑', 'await aiContentApi.update(contentID, { image_prompt: content.image_prompt',
      'confirmation[action] && !window.confirm(confirmation[action])', '确认调用图片API收费服务',
      'idempotency_key: crypto.randomUUID()', 'latestTaskIsImage(detail?.tasks || [])',
      'missingEnglishFields(content).length ?', '未自动重试',
      'uploadedAsset.current?.file === imageFile', 'uploadedAsset.current = asset',
      'library_only: true', 'source: imageSource', 'uploadImageAsset(imageFile)',
      'content.reviewed_version === content.version', '!!content.reviewed_by',
      'missingEnglishFields(content).length === 0', "action === 'approve' && !acknowledged",
      "action === 'reject' && !note.trim()", 'acknowledge_warnings: true',
      'disabled={actionDisabled || !approved}', 'Asia/Shanghai', 'beijingInputToUTC(scheduledAt)',
      "runAction('withdraw')", "runAction('delete', { acknowledge_delete: true })", '.com与.cn',
    ]) expect(source).toContain(text);
    expect(source).not.toMatch(/disabled=\{[^}]*\b(?:text_configured|image_configured|r2_configured)\b/);
  });

  it('shows precise contextual config gaps without auto-saving, defaults or losing unsaved work', () => {
    expect(stepSource('text', 'images')).toContain('文字AI配置与按钮说明');
    expect(stepSource('images', 'review')).toContain('图片AI配置与按钮说明');
    expect(source).toContain("aiServiceConfigMissing(serviceConfig, 'text')");
    expect(source).toContain("aiServiceConfigMissing(serviceConfig, 'image')");
    const links = openings.filter(node => tag(node) === 'Link' && attribute(node, 'target') === '_blank');
    expect(links).toHaveLength(2);
    for (const link of links) {
      expect(attribute(link, 'to')).toBe('/admin/ai-content?tab=settings');
      expect(attribute(link, 'rel')).toBe('noopener noreferrer');
    }
    const discard = functionSource('const discardChanges', 'const save =');
    expect(discard).toContain('window.confirm');
    expect(discard).toContain('setForm(formFrom(content))');
    expect(discard).not.toMatch(/aiContentApi|fetch\(|runAction|setContent|setDetail/);
  });

  it('keeps all task/version/review/schedule/log records accessible in a final collapsed section', () => {
    const history = source.slice(source.indexOf('历史记录（AI任务'));
    for (const text of ['detail.tasks.map', 'task.input_snapshot', 'task.output_snapshot', 'detail.reviews.map', 'detail.schedules.map', 'detail.logs.map']) expect(history).toContain(text);
    expect(source.indexOf('历史记录（AI任务')).toBeGreaterThan(source.indexOf('id="ai-step-publish"'));
    expect(source).toContain('[overflow-wrap:anywhere]');
    expect(source).toContain('min-w-0');
    expect(source).toContain('grid-cols-1');
    expect(source).toContain('whitespace-normal');
  });
});
