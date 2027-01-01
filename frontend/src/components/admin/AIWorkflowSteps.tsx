export const AI_WORKFLOW_STEPS = [
  { id: 'material', label: '导入素材', description: '保留原始Word与原文' },
  { id: 'text', label: '整理与翻译', description: '核对中英文与SEO' },
  { id: 'images', label: '文章配图', description: '火山生图或普通上传' },
  { id: 'review', label: '人工审核', description: '确认当前版本与事实' },
  { id: 'publish', label: '排期发布', description: '仅发布有效审核版本' },
] as const;

export default function AIWorkflowSteps({ currentStep = 1, interactive = true }: { currentStep?: number; interactive?: boolean }) {
  return <nav aria-label="文章操作步骤" className="min-w-0 rounded-xl border bg-white p-3 sm:p-4">
    <ol className="grid min-w-0 grid-cols-1 gap-2 min-[375px]:grid-cols-2 lg:grid-cols-5">
      {AI_WORKFLOW_STEPS.map((step, index) => {
        const current = index + 1 === currentStep;
        const content = <><span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${current ? 'bg-primary text-white' : 'bg-slate-100 text-slate-600'}`}>{index + 1}</span><span className="min-w-0"><span className="block text-sm font-semibold">{step.label}</span><span className="mt-1 block text-xs text-secondary">{step.description}</span></span></>;
        const className = `flex min-w-0 items-start gap-2 rounded-lg border p-3 [overflow-wrap:anywhere] ${current ? 'border-primary/30 bg-primary/5' : 'border-transparent bg-slate-50'}`;
        return <li key={step.id} className="min-w-0">{interactive ? <a href={`#ai-step-${step.id}`} aria-current={current ? 'step' : undefined} className={`${className} hover:border-primary/30 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary`}>{content}</a> : <div className={className} aria-current={current ? 'step' : undefined}>{content}</div>}</li>;
      })}
    </ol>
  </nav>;
}
