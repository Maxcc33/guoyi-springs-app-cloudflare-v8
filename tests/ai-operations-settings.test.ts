import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import type { AIConfig } from '../frontend/src/lib/aiContentApi';
import * as images from '../frontend/src/lib/aiImageProviders';
import * as services from '../frontend/src/lib/aiServiceProviders';

const settings = readFileSync(new URL('../frontend/src/pages/admin/AIContentSettings.tsx', import.meta.url), 'utf8');
const operations = readFileSync(new URL('../frontend/src/pages/admin/AIContent.tsx', import.meta.url), 'utf8');
const compiled = ts.transpileModule(settings, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020 } }).outputText;

type Node = { type: unknown; props: Record<string, any> };
const jsx = (type: unknown, props: Record<string, any>): Node => ({ type, props });
function nodes(root: unknown): Node[] {
  if (Array.isArray(root)) return root.flatMap(nodes);
  if (!root || typeof root !== 'object' || !('props' in root)) return [];
  const node = root as Node;
  return [node, ...nodes(node.props.children)];
}
function text(root: unknown): string {
  if (Array.isArray(root)) return root.map(text).join('');
  if (root && typeof root === 'object' && 'props' in root) return text((root as Node).props.children);
  return typeof root === 'string' || typeof root === 'number' ? String(root) : '';
}
const initial = (overrides: Partial<AIConfig> = {}): AIConfig => ({
  text_configured: false, image_configured: false,
  text_model: '', text_base_url: '', image_model: 'legacy-account-model', image_base_url: 'https://api.openai.com/v1',
  image_adapter: 'openai', image_size: '1536x1024', image_quality: 'high', image_format: 'webp', image_background: 'auto', image_watermark: false,
  text_config_missing: ['AI_TEXT_API_KEY', '文本模型', '文本API地址'], image_config_missing: ['AI_IMAGE_API_KEY'],
  r2_configured: false, source_configured: false,
  schedule: { weekdays: [2, 4], time: '11:35', timezone: 'Asia/Shanghai', enabled: false },
  ...overrides,
});

// Execute the actual TSX with minimal local hook/JSX adapters: no DOM, browser, network or real AI.
function harness(config = initial()) {
  const slots: any[] = [];
  const effects: Array<() => unknown> = [];
  let cursor = 0, mounting = true;
  const api = {
    config: vi.fn().mockResolvedValue(config), facts: vi.fn().mockResolvedValue({ list: [] }),
    saveConfig: vi.fn().mockResolvedValue({ success: true }), createFact: vi.fn().mockResolvedValue({ success: true }),
    updateFact: vi.fn().mockResolvedValue({ success: true }), deleteFact: vi.fn().mockResolvedValue({ success: true }),
  };
  const confirm = vi.fn().mockReturnValue(true);
  vi.stubGlobal('window', { confirm });
  const hooks = {
    useState(value: unknown) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = typeof value === 'function' ? value() : value;
      return [slots[index], (next: unknown) => { slots[index] = typeof next === 'function' ? next(slots[index]) : next; }];
    },
    useRef(value: unknown) { const index = cursor++; if (!(index in slots)) slots[index] = { current: value }; return slots[index]; },
    useCallback(fn: unknown) { return fn; },
    useEffect(fn: () => unknown) { if (mounting) effects.push(fn); },
  };
  const module = { exports: {} as { default: () => Node } };
  const requireLocal = (name: string) => {
    if (name === 'react') return hooks;
    if (name === 'react/jsx-runtime') return { jsx, jsxs: jsx, Fragment: 'Fragment' };
    if (name.endsWith('/aiContentApi')) return { aiContentApi: api, errorMessage: (error: unknown) => error instanceof Error ? error.message : '请求失败', beijingTime: (value: unknown) => String(value || '') };
    if (name.endsWith('/aiImageProviders')) return images;
    if (name.endsWith('/aiServiceProviders')) return services;
    if (name.endsWith('/button')) return { Button: 'Button' };
    if (name.endsWith('/input')) return { Input: 'Input' };
    if (name.endsWith('/textarea')) return { Textarea: 'Textarea' };
    if (name.endsWith('/card')) return { Card: 'Card', CardContent: 'CardContent', CardHeader: 'CardHeader', CardTitle: 'CardTitle' };
    throw new Error(`Unexpected local dependency: ${name}`);
  };
  new Function('require', 'module', 'exports', compiled)(requireLocal, module, module.exports);
  let root: Node;
  const render = () => { cursor = 0; root = module.exports.default(); mounting = false; return root; };
  const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); render(); };
  const find = (predicate: (node: Node) => boolean) => {
    const found = nodes(root).find(predicate);
    if (!found) throw new Error('UI node not found');
    return found;
  };
  const button = (label: string) => find(node => node.type === 'Button' && text(node) === label);
  const input = (label: string) => find(node => node.props['aria-label'] === label && ['Input', 'select', 'input'].includes(String(node.type)));
  const form = (id: string) => find(node => node.type === 'form' && node.props.id === id);
  const click = (label: string) => { button(label).props.onClick(); render(); };
  render();
  const mount = async () => { effects.forEach(effect => effect()); await settle(); };
  return { api, confirm, render, settle, mount, find, button, input, form, click, get root() { return root; } };
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('AI operations order and compatible source contracts', () => {
  it('keeps the five-step guide noninteractive and import ahead of library and compact statistics', () => {
    expect(operations).toContain('<AIWorkflowSteps currentStep={1} interactive={false} />');
    const layout = operations.slice(operations.indexOf('return <div'));
    expect(layout.indexOf('批量导入Word素材')).toBeLessThan(layout.indexOf('素材库（'));
    expect(layout.indexOf('素材库（')).toBeLessThan(layout.indexOf('aria-label="素材状态统计"'));
    for (const label of ['素材管理 / Word导入', '聚合发布日志', '企业事实 / AI与排期配置', '一次性配置', '整理与翻译、配图、人工审核、排期发布']) expect(operations).toContain(label);
    expect(operations).toContain("get('tab') === 'settings'");
  });

  it('retains import limits, lock, truthful progress/results and list request race protection', () => {
    for (const source of ['files.length > 30', 'importLock.current', 'await aiContentApi.importFile', 'result.duplicate', "result.success ? 'success' : 'failed'", 'row.progress === 100', 'row.error', 'row.result?.warnings', 'await load()', 'const request = ++requestID.current', 'request !== requestID.current']) expect(operations).toContain(source);
  });

  it('removes old branded UI, presets, quality and legacy dimension controls', () => {
    for (const source of [settings, operations]) expect(source).not.toMatch(/ChatGPT|OpenAI|openai|chatgpt|OPENAI_IMAGE/);
    expect(settings).not.toContain('image_quality');
    expect(settings).not.toContain('switchImageAdapter');
    expect(settings).not.toContain('图片尺寸');
    expect(settings).not.toMatch(/<option value="(?:compatible|openai|webp|1536x1024|1024x1024|1024x1536)"/);
    for (const label of ['图片分辨率', '图片输出格式', '图片背景', '图片水印', 'VOLCENGINE_IMAGE_SIZES', 'AI_CONFIG_COMPLETE_MESSAGE', 'VOLCENGINE_QUICK_START_URL']) expect(settings).toContain(label);
  });
});

describe('AI settings local component behavior without browser or provider calls', () => {
  it.each(['openai', 'compatible'] as const)('does not migrate or display a legacy %s provider on load', async image_adapter => {
    const original = initial({ image_adapter });
    const ui = harness(original); await ui.mount();
    expect(text(ui.root)).toContain('历史图片服务配置尚未切换，请填入火山预设并保存');
    expect(JSON.stringify(ui.root)).not.toMatch(/api\.openai\.com|legacy-account-model|1536x1024|webp/);
    expect(text(ui.root)).not.toContain(services.AI_CONFIG_COMPLETE_MESSAGE);
    expect(ui.api.saveConfig).not.toHaveBeenCalled();
    expect(original).toEqual(initial({ image_adapter }));
  });

  it('prefills only images while retaining text, quality, scheduling and no automatic save', async () => {
    const original = initial({ text_model: 'existing-text', text_base_url: 'https://text.example.com/v1' });
    const ui = harness(original); await ui.mount(); ui.click('火山引擎Seedream预设');
    expect(ui.input('图片模型').props.value).toBe(images.VOLCENGINE_IMAGE_MODEL);
    expect(ui.input('文本模型').props.value).toBe('existing-text');
    expect(text(ui.root)).toContain('尚未保存/未调用API');
    expect(ui.api.saveConfig).not.toHaveBeenCalled();
    ui.api.config.mockResolvedValue(images.applyVolcengineImagePreset(original));
    ui.form('ai-service-config').props.onSubmit({ preventDefault() {} }); await ui.settle();
    expect(ui.api.saveConfig).toHaveBeenCalledTimes(1);
    expect(ui.api.saveConfig.mock.calls[0][0]).toMatchObject({ ...images.applyVolcengineImagePreset(original), image_quality: 'high', schedule: original.schedule });
    expect(ui.api.config).toHaveBeenCalledTimes(2);
    expect(text(ui.root)).toContain('非密钥配置已保存，但尚缺');
    expect(text(ui.root)).toContain('AI_IMAGE_API_KEY');
  });

  it('text-only and combined presets keep channel isolation until explicit save', async () => {
    const original = initial(); const ui = harness(original); await ui.mount();
    ui.click('火山引擎文本预设');
    expect(ui.input('文本模型').props.value).toBe(services.VOLCENGINE_TEXT_MODEL);
    expect(text(ui.root)).toContain('历史图片服务配置尚未切换');
    expect(ui.api.saveConfig).not.toHaveBeenCalled();
    ui.click('一键填入火山文本与图片预设');
    expect(ui.input('图片模型').props.value).toBe(images.VOLCENGINE_IMAGE_MODEL);
    expect(ui.input('图片分辨率').props.value).toBe('2K');
    expect(ui.input('图片水印').props.checked).toBe(true);
    expect(ui.api.saveConfig).not.toHaveBeenCalled();
  });

  it('keeps service, fact and schedule order and never nests either form', async () => {
    const ui = harness(); await ui.mount();
    const titles = nodes(ui.root).filter(node => node.type === 'CardTitle').map(text);
    expect(titles).toEqual(['1. 火山AI服务', '2. 企业事实库', '3. 每周排期']);
    const forms = nodes(ui.root).filter(node => node.type === 'form');
    expect(forms).toHaveLength(2);
    forms.forEach(form => expect(nodes(form.props.children).filter(node => node.type === 'form')).toHaveLength(0));
    const saveButtons = nodes(ui.root).filter(node => node.type === 'Button' && text(node) === '保存非密钥配置');
    expect(saveButtons).toHaveLength(1);
    expect(saveButtons[0].props.form).toBe('ai-service-config');
    const saveBar = nodes(ui.root).find(node => node.type === 'div' && String(node.props.className).includes('sticky') && nodes(node.props.children).includes(saveButtons[0]));
    expect(saveBar).toBeDefined();
    expect(saveBar!.props.className).toContain('top-[calc(4rem_+_env(safe-area-inset-top)_+_0.5rem)]');
    expect(saveBar!.props.className).toContain('lg:top-2');
    expect(text(ui.root)).toContain('请使用页面上方固定栏的“保存非密钥配置”按钮');
    const schedule = ui.find(node => node.type === 'fieldset' && node.props.form === 'ai-service-config');
    for (const field of nodes(schedule).filter(node => ['Input', 'input'].includes(String(node.type)))) expect(field.props.form).toBe('ai-service-config');
  });

  it('fact confirmation/save does not save or reset dirty service configuration', async () => {
    const ui = harness(); await ui.mount(); ui.click('一键填入火山文本与图片预设');
    ui.find(node => node.type === 'Textarea').props.onChange({ target: { value: '已经人工核实的企业事实。' } }); ui.render();
    ui.find(node => node.type === 'input' && node.props.onChange && text(node.props.children) === '' && nodes(ui.form('ai-fact-form')).includes(node)).props.onChange({ target: { checked: true } }); ui.render();
    ui.form('ai-fact-form').props.onSubmit({ preventDefault() {} }); await ui.settle();
    expect(ui.confirm).toHaveBeenCalledTimes(1);
    expect(ui.api.createFact).toHaveBeenCalledWith('已经人工核实的企业事实。');
    expect(ui.api.saveConfig).not.toHaveBeenCalled();
    expect(ui.input('文本模型').props.value).toBe(services.VOLCENGINE_TEXT_MODEL);
    expect(text(ui.root)).toContain('配置已修改，尚未保存/未调用API');
  });

  it('saves empty services and schedule without choosing a paid model or migrating legacy fields', async () => {
    const original = initial({ image_model: '', image_base_url: '' }); const ui = harness(original); await ui.mount();
    ui.find(node => node.type === 'Input' && node.props.type === 'time').props.onChange({ target: { value: '12:45' } }); ui.render();
    ui.form('ai-service-config').props.onSubmit({ preventDefault() {} });
    ui.form('ai-service-config').props.onSubmit({ preventDefault() {} }); await ui.settle();
    expect(ui.api.saveConfig).toHaveBeenCalledTimes(1);
    expect(ui.api.saveConfig.mock.calls[0][0]).toMatchObject({ text_model: '', image_model: '', text_base_url: '', image_base_url: '', image_adapter: 'openai', image_quality: 'high', image_format: 'webp', schedule: { time: '12:45' } });
    expect(text(ui.root)).toContain('历史图片服务配置尚未切换');
  });

  it('keeps old Seedream output options visibly pending without inserting a model', async () => {
    const ui = harness(initial({ image_adapter: 'volcengine', image_model: '', image_base_url: images.VOLCENGINE_IMAGE_BASE_URL })); await ui.mount();
    expect(ui.input('图片模型').props.value).toBe('');
    expect(ui.input('图片分辨率').props.value).toBe('1536x1024');
    expect(ui.input('图片输出格式').props.value).toBe('webp');
    expect(text(ui.root)).toContain('历史图片输出参数尚未切换');
    expect(text(ui.root)).toContain('历史分辨率（待切换）');
    expect(text(ui.root)).toContain('历史格式（待切换为JPEG/PNG）');
    expect(text(ui.root)).not.toContain(services.AI_CONFIG_COMPLETE_MESSAGE);
    expect(ui.api.saveConfig).not.toHaveBeenCalled();
  });

  it('shows the qualified complete state only after verified reads and removes it for dirty input', async () => {
    const config = images.applyVolcengineImagePreset(services.applyVolcengineTextPreset(initial({
      text_configured: true, image_configured: true, text_config_missing: [], image_config_missing: [],
      source_configured: true, r2_configured: true,
    })));
    const ui = harness(config); await ui.mount();
    expect(text(ui.root).split(services.AI_CONFIG_COMPLETE_MESSAGE)).toHaveLength(3);
    ui.input('文本模型').props.onChange({ target: { value: 'another-supported-model' } }); ui.render();
    expect(text(ui.root)).not.toContain(services.AI_CONFIG_COMPLETE_MESSAGE);
    expect(text(ui.root)).toContain('配置已修改，尚未保存/未调用API');
    expect(ui.api.saveConfig).not.toHaveBeenCalled();
  });

  it('refreshes only after dirty confirmation, and rejects stale requests and failed post-save verification', async () => {
    const ui = harness(); await ui.mount(); ui.click('火山引擎文本预设');
    ui.confirm.mockReturnValueOnce(false); ui.click('刷新配置');
    expect(ui.api.config).toHaveBeenCalledTimes(1);
    let resolveOld!: (value: AIConfig) => void;
    ui.api.config.mockReturnValueOnce(new Promise<AIConfig>(resolve => { resolveOld = resolve; }));
    const refresh = ui.find(node => node.type === 'Button' && text(node) === '刷新配置').props.onClick;
    ui.click('刷新配置');
    ui.api.config.mockResolvedValueOnce(initial({ text_model: 'latest-config' }));
    // Deliberately use the stale render callback to start a newer GET, exercising requestID guards.
    refresh(); await ui.settle();
    resolveOld(initial({ text_model: 'stale-config' })); await ui.settle();
    expect(ui.input('文本模型').props.value).toBe('latest-config');
    ui.api.config.mockRejectedValueOnce(new Error('synthetic GET failed'));
    ui.form('ai-service-config').props.onSubmit({ preventDefault() {} }); await ui.settle();
    expect(text(ui.root)).toContain('非密钥配置已保存，但重新读取配置失败');
    expect(text(ui.root)).toContain('尚不能确认服务配置状态');
    expect(text(ui.root)).not.toContain(services.AI_CONFIG_COMPLETE_MESSAGE);
  });

  it('preserves JPEG/transparent coupling and server-only, R2, source and manual guidance', async () => {
    const ui = harness(images.applyVolcengineImagePreset(initial())); await ui.mount();
    ui.input('图片背景').props.onChange({ target: { value: 'transparent' } }); ui.render();
    expect(ui.input('图片输出格式').props.value).toBe('png');
    ui.input('图片输出格式').props.onChange({ target: { value: 'jpeg' } }); ui.render();
    expect(ui.input('图片背景').props.value).toBe('opaque');
    for (const phrase of ['AI_TEXT_API_KEY', 'AI_IMAGE_API_KEY', '变量和机密', 'CONTENT_SOURCE_ENCRYPTION_KEY', 'R2_PUBLIC_URL', '仍可手工编辑', '无需图片API密钥', '失败或网络中断不会自动重试']) expect(text(ui.root)).toContain(phrase);
    expect(nodes(ui.root).filter(node => node.type === 'a').map(node => node.props.href)).toEqual([services.VOLCENGINE_QUICK_START_URL, 'https://docs.volcengine.com/docs/ark/image-generation-api']);
  });
});
