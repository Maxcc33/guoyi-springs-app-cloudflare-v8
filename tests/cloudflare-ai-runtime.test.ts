import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// Reuse Wrangler's installed workerd/Miniflare and bundler, not Node's fetch mock.
// Every outbound request is routed to an in-memory Worker; no external AI or secrets.
const require = createRequire(import.meta.url);
const tooling = createRequire(require.resolve('wrangler'));
const { Miniflare, convertV4MiniflareOptions } = tooling('miniflare');
const { build } = tooling('esbuild');
const project = fileURLToPath(new URL('../', import.meta.url));
const root = 'https://ark.cn-beijing.volces.com/api/v3';
let runtime: any, upstream: any;

const mock = `let requests=[],kind='success',status=302;
export default {fetch(request){
  const url=new URL(request.url);
  if(url.pathname==='/setup'){requests=[];kind=url.searchParams.get('kind')||'success';status=Number(url.searchParams.get('status')||302);return Response.json({ready:true});}
  if(url.pathname==='/stats')return Response.json({requests});
  requests.push({path:url.pathname,authorization:request.headers.has('Authorization')});
  const redirected=(kind==='text-redirect'&&url.pathname.endsWith('/chat/completions'))||(kind==='image-redirect'&&url.pathname.endsWith('/images/generations'))||(kind==='download-redirect'&&url.pathname==='/runtime.png');
  if(redirected)return new Response('synthetic-private-redirect-body',{status,headers:{Location:'https://untrusted.example.test/target?signature=synthetic-private-signature'}});
  if(url.pathname.endsWith('/chat/completions'))return Response.json({choices:[{message:{content:JSON.stringify({title_en:'Synthetic title',summary_en:'Synthetic summary',content_en:'Synthetic body'})}}]});
  if(url.pathname.endsWith('/images/generations'))return Response.json({data:[{url:'https://synthetic.example.test/runtime.png?signature=synthetic-only'}]});
  if(url.pathname==='/runtime.png')return new Response(Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg=='),c=>c.charCodeAt(0)));
  throw new Error('Unexpected outbound request: redirects must not be followed');
}};`;

async function setup(kind = 'success', status = 302) {
  await upstream.fetch(`http://mock/setup?kind=${kind}&status=${status}`);
}
async function requests() { return (await (await upstream.fetch('http://mock/stats')).json()).requests; }
async function invoke(path: string) { return (await (await runtime.dispatchFetch(`http://localhost/${path}`)).json()) as any; }

beforeAll(async () => {
  const bundled = await build({
    stdin: { resolveDir: project, sourcefile: 'cloudflare-ai-probe.ts', loader: 'ts', contents: `
import { generateTranslation, generateImage, DEFAULT_SCHEDULE } from './functions/_shared/ai-content-ai';
const env={AI_TEXT_API_KEY:'synthetic-runtime-text-key',AI_IMAGE_API_KEY:'synthetic-runtime-image-key'};
const config={text_model:'synthetic-text',text_base_url:'${root}',image_model:'synthetic-image',image_base_url:'${root}',image_adapter:'volcengine',schedule:DEFAULT_SCHEDULE};
export default {async fetch(request){
  const path=new URL(request.url).pathname;
  try {
    // Preserve an explicit legacy probe to prove the prior runtime incompatibility.
    if(path==='/legacy'){await fetch('${root}/chat/completions',{redirect:'error'});return Response.json({success:true});}
    const result=path==='/image'?await generateImage(env as any,config as any,'synthetic image'):await generateTranslation(env as any,config as any,{title_zh:'合成标题',summary_zh:'合成摘要',content_zh:'合成正文'});
    return Response.json({success:true,fields:'fields'in result?result.fields:undefined,imageBytes:'bytes'in result?result.bytes.length:undefined});
  }catch(error){return Response.json({success:false,name:(error as Error).name,error:(error as Error).message});}
}};` },
    bundle: true, platform: 'browser', format: 'esm', write: false,
  });
  const options = { cf: false, workers: [
    { name: 'probe', modules: true, compatibilityDate: '2026-01-01', outboundService: 'mock', script: bundled.outputFiles[0].text },
    { name: 'mock', modules: true, compatibilityDate: '2026-01-01', script: mock },
  ] };
  runtime = new Miniflare(typeof convertV4MiniflareOptions === 'function' ? convertV4MiniflareOptions(options) : options);
  upstream = await runtime.getWorker('mock');
}, 30000);
beforeEach(async () => { await setup(); });
afterAll(async () => { await runtime?.dispose(); });

describe('Cloudflare old-date AI fetch compatibility and fail-closed redirects', () => {
  it('proves legacy redirect:error fails before any upstream request on an older compatibility date', async () => {
    const result = await invoke('legacy');
    expect(result.success).toBe(false); expect(result.name).toBe('TypeError');
    expect(result.error).toMatch(/redirect/i);
    expect(await requests()).toEqual([]);
  });

  it('translates through the actual backend on that same runtime with one authenticated request', async () => {
    const result = await invoke('translate');
    expect(result).toEqual({ success: true, fields: { title_en: 'Synthetic title', summary_en: 'Synthetic summary', content_en: 'Synthetic body' } });
    expect(await requests()).toEqual([{ path: '/api/v3/chat/completions', authorization: true }]);
  });

  it('generates and downloads an image with no Authorization on the signed-URL download', async () => {
    const result = await invoke('image');
    expect(result.success).toBe(true); expect(result.imageBytes).toBeGreaterThan(0);
    expect(await requests()).toEqual([
      { path: '/api/v3/images/generations', authorization: true },
      { path: '/runtime.png', authorization: false },
    ]);
  });

  it.each([301, 302, 303, 307, 308])('blocks an actual HTTP %s redirect without a destination request or raw response leakage', async status => {
    await setup('text-redirect', status);
    const result = await invoke('translate');
    expect(result.success).toBe(false); expect(result.error).toContain(`HTTP ${status}`);
    expect(result.error).toContain('已阻止跳转'); expect(result.error).toContain('未自动重试');
    expect(result.error).not.toContain('synthetic-private'); expect(result.error).not.toContain('untrusted.example.test');
    expect(await requests()).toEqual([{ path: '/api/v3/chat/completions', authorization: true }]);
  });

  it.each([301, 302, 303, 307, 308])('blocks an image API HTTP %s redirect without downloading or repeating generation', async status => {
    await setup('image-redirect', status);
    const result = await invoke('image');
    expect(result.success).toBe(false); expect(result.error).toContain(`HTTP ${status}`);
    expect(result.error).toContain('已阻止跳转'); expect(result.error).toContain('计费结果未知');
    expect(result.error).not.toContain('synthetic-private'); expect(result.error).not.toContain('untrusted.example.test');
    expect(await requests()).toEqual([{ path: '/api/v3/images/generations', authorization: true }]);
  });

  it.each([301, 302, 303, 307, 308])('blocks a signed-image download HTTP %s redirect without following it or repeating generation', async status => {
    await setup('download-redirect', status);
    const result = await invoke('image');
    expect(result.success).toBe(false); expect(result.error).toContain('图片下载失败');
    expect(result.error).toContain('不自动重试'); expect(result.error).not.toContain('signature');
    expect(await requests()).toEqual([
      { path: '/api/v3/images/generations', authorization: true },
      { path: '/runtime.png', authorization: false },
    ]);
  });
});
