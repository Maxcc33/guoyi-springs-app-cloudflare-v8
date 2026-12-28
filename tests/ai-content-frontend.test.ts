import { describe, expect, it } from 'vitest';
import { missingEnglishFields, plainBody, AI_CATEGORIES } from '../frontend/src/lib/aiContentApi';
import { assertEnglish, missingEnglish } from '../functions/_shared/ai-content';

describe('Bilingual editing helpers', () => {
  it('reports missing title, summary and body separately', () => {
    expect(missingEnglishFields({ title_en: '', summary_en: '  ', content_en: '[]' })).toEqual(['英文标题', '英文摘要', '英文正文']);
    expect(missingEnglishFields({ title_en: 'Spring selection', summary_en: '', content_en: 'First paragraph.' })).toEqual(['英文摘要']);
  });
  it('accepts published JSON paragraphs and manually edited plain text', () => {
    const content = { title_en: 'Spring selection', summary_en: 'A technical overview.', content_en: JSON.stringify(['First paragraph.', 'Second paragraph.']) };
    expect(missingEnglishFields(content)).toEqual([]);
    expect(plainBody(content.content_en)).toBe('First paragraph.\n\nSecond paragraph.');
    expect(missingEnglishFields({ ...content, content_en: 'First paragraph.\n\nSecond paragraph.' })).toEqual([]);
  });
  it('rejects empty JSON paragraphs at the server review boundary', () => {
    const content = { title_en: 'Spring selection', summary_en: 'A technical overview.', content_en: '[]' };
    for (const body of ['[]', '["", "  "]', '[1]']) {
      expect(missingEnglish({ ...content, content_en: body })).toEqual(['content_en']);
      expect(() => assertEnglish({ ...content, content_en: body })).toThrow('英文标题、摘要与正文不能为空');
    }
    expect(() => assertEnglish({ ...content, content_en: '["A translated paragraph."]' })).not.toThrow();
  });
  it('keeps the three fixed bilingual category mappings in the required order', () => {
    expect(AI_CATEGORIES).toEqual([
      { zh: '技术文章', en: 'Technical Article' },
      { zh: '公司动态', en: 'Company News' },
      { zh: '客户案例', en: 'Customer Case' },
    ]);
  });
});
