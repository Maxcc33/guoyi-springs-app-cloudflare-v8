import { describe, expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";
import {
  extractDocxFields,
  parseDocx,
} from "../functions/_shared/ai-content-docx";
import { CATEGORIES, EDIT_FIELDS } from "../functions/_shared/ai-content";

// All text below is invented for these tests. No attachment or existing suite is read.
type FixtureBlock =
  | { type: "paragraph"; text: string; style?: string }
  | { type: "table"; rows: string[][] };
const paragraph = (text: string, style?: string): FixtureBlock =>
  style ? { type: "paragraph", text, style } : { type: "paragraph", text };
const table = (rows: string[][]): FixtureBlock => ({ type: "table", rows });
const xmlEscape = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&apos;");
function runs(text: string): string {
  return text.split(/(\t|\n)/).map((part) => {
    if (part === "\t") return "<w:r><w:tab/></w:r>";
    if (part === "\n") return "<w:r><w:br/></w:r>";
    return `<w:r><w:t xml:space="preserve">${xmlEscape(part)}</w:t></w:r>`;
  }).join("");
}
function paragraphXml(text: string, style?: string): string {
  const properties = style
    ? `<w:pPr><w:pStyle w:val="${xmlEscape(style)}"/></w:pPr>`
    : "";
  return `<w:p>${properties}${runs(text)}</w:p>`;
}
function blockXml(block: FixtureBlock): string {
  if (block.type === "paragraph") return paragraphXml(block.text, block.style);
  const width = Math.max(0, ...block.rows.map((row) => row.length));
  const grid = Array.from({ length: width }, () => '<w:gridCol w:w="2400"/>').join("");
  const rows = block.rows.map((row) => `<w:tr>${row.map((cell) =>
    `<w:tc><w:tcPr><w:tcW w:w="2400" w:type="dxa"/></w:tcPr>${paragraphXml(cell)}</w:tc>`,
  ).join("")}</w:tr>`).join("");
  return `<w:tbl><w:tblPr/><w:tblGrid>${grid}</w:tblGrid>${rows}</w:tbl>`;
}
function syntheticDocx(blocks: FixtureBlock[]): Uint8Array {
  const wordNamespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const parts: Record<string, string> = {
    "[Content_Types].xml": '<?xml version="1.0" encoding="UTF-8"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>',
    "_rels/.rels": '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    "word/_rels/document.xml.rels": '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>',
    "word/styles.xml": `<w:styles xmlns:w="${wordNamespace}">` +
      ["Title", "标题", "Heading1"].map((style) =>
        `<w:style w:type="paragraph" w:styleId="${xmlEscape(style)}"><w:name w:val="${xmlEscape(style)}"/></w:style>`,
      ).join("") + '</w:styles>',
    "word/document.xml": '<?xml version="1.0" encoding="UTF-8"?>' +
      `<w:document xmlns:w="${wordNamespace}"><w:body>${blocks.map(blockXml).join("")}<w:sectPr/></w:body></w:document>`,
  };
  // ZIP timestamps use local calendar components; avoid the current date entirely.
  return zipSync(Object.fromEntries(Object.entries(parts).map(([name, xml]) =>
    [name, [strToU8(xml), { mtime: new Date(2020, 0, 1, 0, 0, 0), level: 6 }]],
  )));
}
const parse = (blocks: FixtureBlock[]) => parseDocx(syntheticDocx(blocks), "anonymous-fixture.docx");
const extract = (blocks: FixtureBlock[]) => extractDocxFields(blocks, "anonymous-fixture.docx");
const joinedFields = (fields: Record<string, string>) => Object.values(fields).join("\n");
const decodeList = (value: string | undefined): string[] => {
  expect(typeof value).toBe("string");
  const decoded: unknown = JSON.parse(value!);
  expect(Array.isArray(decoded)).toBe(true);
  expect((decoded as unknown[]).every((item) => typeof item === "string")).toBe(true);
  return decoded as string[];
};
const expectTitleFallback = (warnings: string[]) =>
  expect(warnings.join("\n")).toMatch(/未识别明确标题|未识别标题标识/);
const expectBodyFallback = (warnings: string[]) =>
  expect(warnings.join("\n")).toMatch(/未识别正文标识/);

describe("anonymous synthetic DOCX parsing and field boundaries", () => {
  it("preserves paragraph style, XML text, line breaks, tabs, tables and source warnings", () => {
    const blocks = [
      paragraph("匿名结构示例", "Title"),
      paragraph("正文"),
      paragraph("材料 A & B <样件>\n第二行\t保留制表符"),
      table([["项目", "说明"], ["匿名样件", "第一行\n第二行"]]),
    ];
    const bytes = syntheticDocx(blocks);
    expect(bytes).toEqual(syntheticDocx(blocks));
    const parsed = parseDocx(bytes, "anonymous-fixture.DOCX");
    expect(parsed.blocks).toEqual(blocks);
    expect(parsed.tables).toEqual([[["项目", "说明"], ["匿名样件", "第一行\n第二行"]]]);
    expect(parsed.raw_text).toBe("匿名结构示例\n\n正文\n\n材料 A & B <样件>\n第二行\t保留制表符\n\n项目\t说明\n匿名样件\t第一行\n第二行");
    expect(parsed.fields.content_zh).toContain("第二行\t保留制表符");
    expect(parsed.fields.content_zh).toContain("项目\t说明\n匿名样件\t第一行\n第二行");
    expect(parsed.warnings.join("\n")).toMatch(/企业.*未核实/);
    expect(parsed.warnings.join("\n")).toMatch(/合并单元格.*复杂版式/);
  });

  it("retains original Chinese metadata labels and two-column metadata tables", () => {
    const parsed = parse([
      table([["中文标题", "匿名技术说明"], ["中文分类：", "技术文章"], ["关键字", "样件，结构;校核"]]),
      paragraph("文章摘要：匿名摘要。"),
      paragraph("英文摘要：A synthetic summary."),
      paragraph("图片提示词：匿名线稿"),
      paragraph("文章正文：正文首段。"),
      paragraph("正文次段。"),
      paragraph("英文正文：Synthetic body."),
    ]);
    expect(parsed.title).toBe("匿名技术说明");
    expect(parsed.fields).toMatchObject({
      category_zh: "技术文章", category_en: "Technical Article",
      summary_zh: "匿名摘要。", summary_en: "A synthetic summary.",
      image_prompt: "匿名线稿", content_zh: "正文首段。\n\n正文次段。",
      content_en: "Synthetic body.",
    });
    expect(decodeList(parsed.fields.keywords)).toEqual(["样件", "结构", "校核"]);
    expect(parsed.raw_text).toContain("中文标题\t匿名技术说明");
    expect(parsed.tables).toHaveLength(1);
  });

  it("retains existing case-insensitive English labels without inventing translations", () => {
    const { fields, warnings } = extract([
      paragraph("TITLE: Anonymous technical note"),
      paragraph("title_en: Explicit English title"),
      paragraph("SEO TITLE: Explicit SEO title"),
      paragraph("SEO DESCRIPTION: Explicit SEO description"),
      paragraph("KEYWORDS: alpha, beta; gamma"),
      paragraph("正文：匿名正文。"),
    ]);
    expect(fields).toMatchObject({
      title_zh: "Anonymous technical note", title_en: "Explicit English title",
      seo_title: "Explicit SEO title", seo_description: "Explicit SEO description",
      content_zh: "匿名正文。", category_en: "",
    });
    expect(decodeList(fields.keywords)).toEqual(["alpha", "beta", "gamma"]);
    expect(fields.summary_zh ?? "").toBe("");
    expect(fields.content_en ?? "").toBe("");
    expect(warnings.join("\n")).not.toMatch(/未识别明确标题|未识别标题标识/);
  });

  it("recognizes each new category alias and only maps predefined categories", () => {
    for (const [label, category, english] of [
      ["所属分类", "技术文章", "Technical Article"],
      ["所属类别", "公司动态", "Company News"],
      ["文章类别", "客户案例", "Customer Case"],
    ]) {
      const parsed = parse([paragraph("标题：匿名分类示例"), paragraph(`${label}：${category}`), paragraph("正文：匿名正文。")]);
      expect(parsed.fields.category_zh, label).toBe(category);
      expect(parsed.fields.category_en, label).toBe(english);
      expect(parsed.fields.content_zh, label).toBe("匿名正文。");
    }
  });

  it("recognizes standalone labels with Markdown, bold, Chinese and numeric prefixes", () => {
    const { fields } = extract([
      paragraph("# **标题**：匿名排版示例"),
      paragraph("**SEO 标题**：匿名 SEO 标题"),
      paragraph("SEO 描述：匿名 SEO 描述"),
      paragraph("一、正文"), paragraph("匿名正文。"),
      paragraph("2. 适合配图建议"), paragraph("匿名侧视图"),
      paragraph("### **内部链接建议**"), paragraph("/technical/anonymous"),
    ]);
    expect(fields).toMatchObject({ title_zh: "匿名排版示例", seo_title: "匿名 SEO 标题", seo_description: "匿名 SEO 描述", content_zh: "匿名正文。" });
    expect(decodeList(fields.image_suggestions)).toEqual(["匿名侧视图"]);
    expect(decodeList(fields.internal_links)).toEqual(["/technical/anonymous"]);
  });

  it("keeps multiline body, unknown colon paragraphs, ordinary subheadings and URLs", () => {
    const { fields } = extract([
      paragraph("标题：匿名正文边界"), paragraph("正文"),
      paragraph("第一行。\n第二行。"),
      paragraph("注意事项：此句是正文，不是元数据。"),
      paragraph("结构设计原则"),
      paragraph("正文内容：这不是完整的已知标签。"),
      paragraph("关于分类：此句仍是正文。"),
      paragraph("https://example.invalid/reference:title"),
      paragraph("请参阅内部链接建议：这里是普通句子。"),
    ]);
    expect(fields.content_zh).toContain("第一行。");
    expect(fields.content_zh).toContain("第二行。");
    for (const text of ["注意事项：此句是正文，不是元数据。", "结构设计原则", "正文内容：这不是完整的已知标签。", "关于分类：此句仍是正文。", "https://example.invalid/reference:title", "请参阅内部链接建议：这里是普通句子。"]) {
      expect(fields.content_zh).toContain(text);
    }
    expect(fields.category_zh ?? "").toBe("");
    expect(fields.internal_links ?? "").toBe("");
  });

  it("collects both image-suggestion aliases, paragraphs and table text into a JSON array", () => {
    const blocks = [paragraph("标题：匿名配图示例"), paragraph("正文：仅正文。"),
      paragraph("适合配图建议"), paragraph("主体匿名线稿"), paragraph("细部匿名示意"),
      table([["视角", "图示说明"], ["侧面", "配图表格专用标记"]]),
      paragraph("文章配图建议：补充匿名方案")];
    const parsed = parse(blocks);
    const list = decodeList(parsed.fields.image_suggestions);
    expect(list).toEqual(expect.arrayContaining(["主体匿名线稿", "细部匿名示意", "补充匿名方案"]));
    expect(list.join("\n")).toContain("视角\t图示说明");
    expect(list.join("\n")).toContain("侧面\t配图表格专用标记");
    expect(parsed.fields.content_zh).toBe("仅正文。");
    expect(parsed.raw_text).toContain("配图表格专用标记");
    expect(parsed.blocks).toEqual(blocks);
    expect(parsed.tables).toEqual([[["视角", "图示说明"], ["侧面", "配图表格专用标记"]]]);
  });

  it("collects both internal-link aliases, paragraphs and table URLs without body leakage", () => {
    const parsed = parse([paragraph("标题：匿名内链示例"), paragraph("正文：仅正文。"),
      paragraph("内部链接建议"), paragraph("/technical/anonymous-a"),
      paragraph("https://example.invalid/technical/anonymous-b"),
      table([["锚文本", "目标"], ["匿名链接表格", "/technical/anonymous-c"]]),
      paragraph("文章内链建议：/technical/anonymous-d")]);
    const list = decodeList(parsed.fields.internal_links);
    expect(list).toEqual(expect.arrayContaining(["/technical/anonymous-a", "https://example.invalid/technical/anonymous-b", "/technical/anonymous-d"]));
    expect(list.join("\n")).toContain("匿名链接表格\t/technical/anonymous-c");
    expect(parsed.fields.content_zh).toBe("仅正文。");
    expect(parsed.raw_text).toContain("https://example.invalid/technical/anonymous-b");
    expect(parsed.tables).toHaveLength(1);
  });

  it("isolates every exact reference or operational heading as source-only material", () => {
    for (const heading of ["参考资料", "参考文献", "References", "计划说明", "运营说明", "运营计划"]) {
      const blocks = [paragraph("标题：匿名来源隔离"), paragraph("正文：正文保留。"),
        paragraph(heading), paragraph("来源专用标记，不进入工作稿。"),
        table([["来源项目", "来源表格专用标记"]]),
        paragraph("适合配图建议"), paragraph("允许的匿名图示")];
      const parsed = parse(blocks);
      expect(parsed.fields.content_zh, heading).toBe("正文保留。");
      expect(joinedFields(parsed.fields), heading).not.toContain("来源专用标记");
      expect(joinedFields(parsed.fields), heading).not.toContain("来源表格专用标记");
      expect(Object.keys(parsed.fields).every((key) => (EDIT_FIELDS as readonly string[]).includes(key)), heading).toBe(true);
      expect(decodeList(parsed.fields.image_suggestions), heading).toEqual(["允许的匿名图示"]);
      expect(parsed.raw_text, heading).toContain(heading);
      expect(parsed.raw_text, heading).toContain("来源专用标记");
      expect(parsed.blocks, heading).toEqual(blocks);
      expect(parsed.tables, heading).toEqual([[["来源项目", "来源表格专用标记"]]]);
    }
  });

  it("does not discard ordinary prose that merely contains a source-only heading name", () => {
    const { fields } = extract([paragraph("标题：匿名精确匹配"), paragraph("正文"),
      paragraph("参考资料整理方法"), paragraph("参考文献的使用应核对来源。"),
      paragraph("References are checked manually."),
      paragraph("计划说明不是本段的独立章节标题。"), paragraph("运营计划需要人工讨论。")]);
    for (const text of ["参考资料整理方法", "参考文献的使用应核对来源。", "References are checked manually.", "计划说明不是本段的独立章节标题。", "运营计划需要人工讨论。"]) {
      expect(fields.content_zh).toContain(text);
    }
  });

  it("uses Title, 标题 and Heading1 styles before the first body without a title-fallback warning", () => {
    for (const style of ["Title", "标题", "Heading1"]) {
      const parsed = parse([paragraph("匿名样式标题", style), paragraph("正文"), paragraph("匿名样式正文。")]);
      expect(parsed.blocks[0], style).toEqual({ type: "paragraph", text: "匿名样式标题", style });
      expect(parsed.title, style).toBe("匿名样式标题");
      expect(parsed.fields.content_zh, style).toBe("匿名样式正文。");
      expect(parsed.warnings.join("\n"), style).not.toMatch(/未识别明确标题|未识别标题标识/);
    }
  });

  it("still warns when an ordinary first paragraph is used as the fallback title", () => {
    const parsed = parse([paragraph("匿名普通首段"), paragraph("正文"), paragraph("匿名正文，无额外事实。")]);
    expect(parsed.title).toBe("匿名普通首段");
    expect(parsed.fields.content_zh).toBe("匿名正文，无额外事实。");
    expectTitleFallback(parsed.warnings);
    for (const field of ["title_en", "summary_zh", "summary_en", "content_en", "category_zh"]) {
      expect(parsed.fields[field] ?? "").toBe("");
    }
    expect(parsed.warnings.join("\n")).toMatch(/企业.*未核实/);
  });

  it("retains fallback paragraphs and tables but removes separately headed image, link and operational plans", () => {
    const parsed = parse([paragraph("标题：匿名回退示例"), paragraph("无正文标签的首段。"),
      table([["回退项目", "回退表格数据"]]), paragraph("无正文标签的次段。"),
      paragraph("适合配图建议"), paragraph("不应混入正文的匿名图示"),
      table([["配图计划", "匿名计划表"]]),
      paragraph("内部链接建议"), paragraph("/plans/anonymous-link"),
      paragraph("运营计划"), paragraph("不应混入正文的运营标记")]);
    expectBodyFallback(parsed.warnings);
    expect(parsed.fields.content_zh).toContain("无正文标签的首段。");
    expect(parsed.fields.content_zh).toContain("回退项目\t回退表格数据");
    expect(parsed.fields.content_zh).toContain("无正文标签的次段。");
    expect(parsed.fields.content_zh).not.toMatch(/匿名图示|匿名计划表|anonymous-link|运营标记/);
    expect(decodeList(parsed.fields.image_suggestions).join("\n")).toContain("不应混入正文的匿名图示");
    expect(decodeList(parsed.fields.image_suggestions).join("\n")).toContain("配图计划\t匿名计划表");
    expect(decodeList(parsed.fields.internal_links)).toEqual(["/plans/anonymous-link"]);
    expect(joinedFields(parsed.fields)).not.toContain("运营标记");
    expect(parsed.raw_text).toContain("运营标记");
    expect(parsed.tables).toHaveLength(2);
  });

  it("never consumes following unlabelled paragraphs into inline single-value metadata", () => {
    const { fields, warnings } = extract([
      paragraph("标题：匿名单值标题"), paragraph("标题后的回退候选。"),
      paragraph("所属分类：技术文章"), paragraph("分类后的回退候选。"),
      paragraph("关键词：匿名甲，匿名乙"), paragraph("关键词后的回退候选。"),
      paragraph("SEO 标题：匿名单值 SEO"), paragraph("SEO 标题后的回退候选。"),
      paragraph("SEO 描述：匿名单值描述"), paragraph("SEO 描述后的回退候选。"),
    ]);
    expect(fields).toMatchObject({ title_zh: "匿名单值标题", category_zh: "技术文章", seo_title: "匿名单值 SEO", seo_description: "匿名单值描述" });
    expect(decodeList(fields.keywords)).toEqual(["匿名甲", "匿名乙"]);
    for (const text of ["标题后的回退候选。", "分类后的回退候选。", "关键词后的回退候选。", "SEO 标题后的回退候选。", "SEO 描述后的回退候选。"]) {
      expect(fields.content_zh).toContain(text);
    }
    expect(fields.content_zh).not.toContain("匿名单值标题");
    expect(fields.content_zh).not.toContain("匿名单值描述");
    expectBodyFallback(warnings);
  });

  it("captures only the next paragraph as a standalone SEO label value", () => {
    const { fields, warnings } = extract([paragraph("标题：匿名 SEO 下一段"),
      paragraph("SEO 标题"), paragraph("下一段匿名 SEO 标题"), paragraph("SEO 标题值之后的正文候选。"),
      paragraph("SEO 描述"), paragraph("下一段匿名 SEO 描述"), paragraph("SEO 描述值之后的正文候选。")]);
    expect(fields.seo_title).toBe("下一段匿名 SEO 标题");
    expect(fields.seo_description).toBe("下一段匿名 SEO 描述");
    expect(fields.content_zh).toContain("SEO 标题值之后的正文候选。");
    expect(fields.content_zh).toContain("SEO 描述值之后的正文候选。");
    expect(fields.content_zh).not.toContain("下一段匿名 SEO 标题");
    expectBodyFallback(warnings);
  });

  it("leaves invalid categories empty, preserves verification warnings and invents no facts or summaries", () => {
    const categoriesBefore = { ...CATEGORIES };
    const parsed = parse([paragraph("标题：匿名未核实资料"), paragraph("文章类别：虚构分类"),
      paragraph("正文：匿名企业声称具备某项能力；该声称未经核实。")]);
    expect(parsed.fields.category_zh).toBe("");
    expect(parsed.fields.category_en).toBe("");
    expect(parsed.warnings.join("\n")).toMatch(/未识别分类.*虚构分类/);
    expect(parsed.warnings.join("\n")).toMatch(/企业.*未核实/);
    expect(CATEGORIES).toEqual(categoriesBefore);
    expect(CATEGORIES).toEqual({ 技术文章: "Technical Article", 公司动态: "Company News", 客户案例: "Customer Case" });
    for (const field of ["title_en", "summary_zh", "summary_en", "content_en"]) expect(parsed.fields[field] ?? "").toBe("");
    expect(Object.keys(parsed.fields).every((key) => (EDIT_FIELDS as readonly string[]).includes(key))).toBe(true);
    expect(parsed.raw_text).toContain("该声称未经核实");
  });

  it("imports only the first explicitly titled article and isolates every later article block", () => {
    for (const explicitBody of [true, false]) {
      const blocks = [paragraph("标题：匿名第一篇"), paragraph("所属类别：技术文章"),
        paragraph(explicitBody ? "正文：第一篇正文专用标记。" : "第一篇正文专用标记。"),
        paragraph("适合配图建议：第一篇图示"),
        paragraph("标题：第二篇隔离标题"), paragraph("分类：公司动态"),
        paragraph("摘要：第二篇隔离摘要"), paragraph("正文：第二篇隔离正文"),
        table([["第二篇隔离表格", "第二篇隔离数据"]]),
        paragraph("内部链接建议：/second-article-only"),
        paragraph("适合配图建议：第二篇隔离图示"),
        paragraph("标题：第三篇隔离标题"), paragraph("正文：第三篇隔离正文")];
      const parsed = parse(blocks);
      expect(parsed.title).toBe("匿名第一篇");
      expect(parsed.fields.category_zh).toBe("技术文章");
      expect(parsed.fields.content_zh).toBe("第一篇正文专用标记。");
      expect(decodeList(parsed.fields.image_suggestions)).toEqual(["第一篇图示"]);
      expect(joinedFields(parsed.fields)).not.toMatch(/第二篇|第三篇|second-article-only/);
      expect(parsed.warnings.join("\n")).toMatch(/多个文章标题|多篇文章|多个标题/);
      expect(parsed.raw_text).toContain("第二篇隔离正文");
      expect(parsed.raw_text).toContain("第三篇隔离正文");
      expect(parsed.blocks).toEqual(blocks);
      expect(parsed.tables).toEqual([[["第二篇隔离表格", "第二篇隔离数据"]]]);
      if (!explicitBody) expectBodyFallback(parsed.warnings);
    }
  });

  it("does not promote a Word Heading1 paragraph inside an established body into article metadata", () => {
    const blocks = [paragraph("标题：匿名已有标题"), paragraph("正文"), paragraph("匿名首个正文段落。"),
      paragraph("匿名普通正文小标题", "Heading1"), paragraph("小标题下的匿名正文。")];
    const parsed = parse(blocks);
    expect(parsed.title).toBe("匿名已有标题");
    expect(parsed.fields.content_zh).toContain("匿名首个正文段落。");
    expect(parsed.fields.content_zh).toContain("匿名普通正文小标题");
    expect(parsed.fields.content_zh).toContain("小标题下的匿名正文。");
    expect(parsed.blocks).toEqual(blocks);
    expect(parsed.warnings.join("\n")).not.toMatch(/多个文章标题|多篇文章|多个标题/);
  });
  it("never lets styled titles inside a leading operational section replace the actual article", () => {
    for (const style of ["Title", "标题", "Heading1"]) {
      const parsed = parse([
        paragraph("运营说明"), paragraph("匿名内部执行计划", style),
        paragraph("运营专用内容。"), table([["计划项目", "运营专用表格"]]),
        paragraph("标题：匿名真正文章"), paragraph("正文：真正正文。"),
      ]);
      expect(parsed.title, style).toBe("匿名真正文章");
      expect(parsed.fields.content_zh, style).toBe("真正正文。");
      expect(joinedFields(parsed.fields), style).not.toMatch(/内部执行计划|运营专用/);
      expect(parsed.raw_text, style).toContain("运营专用内容。");
      expect(parsed.warnings.join("\n"), style).not.toMatch(/多个文章标题/);
    }
  });

  it("extracts wholly labelled metadata tables after the body and resumes following body text", () => {
    const parsed = parse([
      paragraph("标题：匿名表格位置"), paragraph("正文：正文首段。"),
      table([["SEO 标题", "匿名搜索标题"], ["所属分类", "技术文章"]]),
      paragraph("正文末段。"), table([["匿名材料", "匿名数据"]]),
      paragraph("适合配图建议"), table([["标题", "匿名图示标题"], ["关键词", "匿名图示关键词"]]),
    ]);
    expect(parsed.fields.seo_title).toBe("匿名搜索标题");
    expect(parsed.fields.category_zh).toBe("技术文章");
    expect(parsed.fields.content_zh).toBe("正文首段。\n\n正文末段。\n\n匿名材料\t匿名数据");
    expect(parsed.fields.content_zh).not.toMatch(/SEO 标题|所属分类|匿名图示/);
    expect(decodeList(parsed.fields.image_suggestions)).toEqual(["标题\t匿名图示标题", "关键词\t匿名图示关键词"]);
    expect(parsed.title).toBe("匿名表格位置");
    expect(parsed.fields.keywords ?? "").toBe("");
    expect(parsed.raw_text).toContain("SEO 标题\t匿名搜索标题");
    expect(parsed.tables).toHaveLength(3);
  });

  it("isolates a second real Word Title without treating body Heading1 as another article", () => {
    for (const style of ["Title", "标题"]) {
      const parsed = parse([
        paragraph("匿名第一篇", style), paragraph("正文：第一篇正文。"),
        paragraph("第一篇正文小标题", "Heading1"), paragraph("小标题后的第一篇正文。"),
        paragraph("适合配图建议：第一篇图示"), paragraph("匿名第二篇", style),
        paragraph("正文：第二篇隔离正文。"), table([["第二篇隔离参数", "隔离值"]]),
        paragraph("适合配图建议：第二篇隔离图示"),
      ]);
      expect(parsed.title, style).toBe("匿名第一篇");
      expect(parsed.fields.content_zh, style).toBe("第一篇正文。\n\n第一篇正文小标题\n\n小标题后的第一篇正文。");
      expect(decodeList(parsed.fields.image_suggestions), style).toEqual(["第一篇图示"]);
      expect(joinedFields(parsed.fields), style).not.toContain("第二篇");
      expect(parsed.warnings.join("\n"), style).toMatch(/多个文章标题/);
      expect(parsed.raw_text, style).toContain("第二篇隔离正文。");
      expect(parsed.tables, style).toHaveLength(1);
    }
  });
});
