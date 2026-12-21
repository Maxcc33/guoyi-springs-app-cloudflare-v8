import { unzipSync, strFromU8 } from "fflate";
import { XMLParser, XMLValidator } from "fast-xml-parser";
import { ContentError, CATEGORIES } from "./ai-content";
export const MAX_DOCX_BYTES = 10 * 1024 * 1024;
const MAX_XML_BYTES = 16 * 1024 * 1024;
type Node = Record<string, unknown>;
export interface ParsedDocx {
  raw_text: string;
  blocks: (
    | { type: "paragraph"; text: string; style?: string }
    | { type: "table"; rows: string[][] }
  )[];
  tables: string[][][];
  warnings: string[];
  title: string;
  fields: Record<string, string>;
}
function children(node: Node, name: string): Node[] {
  return Array.isArray(node[name]) ? (node[name] as Node[]) : [];
}
function textFrom(nodes: Node[]): string {
  let out = "";
  for (const node of nodes) {
    for (const [key, value] of Object.entries(node)) {
      if (key === "#text") out += String(value ?? "");
      else if (key === "w:tab") out += "\t";
      else if (key === "w:br" || key === "w:cr") out += "\n";
      else if (key !== ":@" && Array.isArray(value))
        out += textFrom(value as Node[]);
    }
  }
  return out;
}
export function parseDocx(bytes: Uint8Array, filename: string): ParsedDocx {
  if (
    !/\.docx$/i.test(filename) ||
    bytes.length < 4 ||
    bytes[0] !== 0x50 ||
    bytes[1] !== 0x4b
  )
    throw new ContentError("仅支持真实 DOCX 文件");
  if (bytes.length > MAX_DOCX_BYTES)
    throw new ContentError("DOCX 最大 10MB", 413);
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, {
      filter: (f) => {
        if (f.name !== "word/document.xml") return false;
        if (f.originalSize > MAX_XML_BYTES)
          throw new ContentError("DOCX 解压后的正文过大", 413);
        return true;
      },
    });
  } catch (e) {
    if (e instanceof ContentError) throw e;
    throw new ContentError("DOCX 压缩结构损坏");
  }
  const xmlBytes = files["word/document.xml"];
  if (!xmlBytes?.length || xmlBytes.length > MAX_XML_BYTES)
    throw new ContentError("DOCX 缺少有效正文");
  const xml = strFromU8(xmlBytes);
  if (/<!DOCTYPE|<!ENTITY/i.test(xml))
    throw new ContentError("不支持包含外部实体的 DOCX");
  if (XMLValidator.validate(xml) !== true)
    throw new ContentError("DOCX 正文 XML 损坏");
  let document: Node[];
  try {
    document = new XMLParser({
      preserveOrder: true,
      ignoreAttributes: false,
      trimValues: false,
      parseTagValue: false,
      processEntities: true,
    }).parse(xml);
  } catch {
    throw new ContentError("DOCX 正文 XML 损坏");
  }
  const root = document.find((n) => "w:document" in n);
  const body = root && children(root, "w:document").find((n) => "w:body" in n);
  if (!body) throw new ContentError("DOCX 正文结构无效");
  const blocks: ParsedDocx["blocks"] = [],
    tables: string[][][] = [];
  const warnings = [
    "原文中的企业资质、产能、客户及数字尚未核实，请人工确认；不会自动写入事实库。",
  ];
  for (const block of children(body, "w:body")) {
    if ("w:p" in block) {
      const nodes = children(block, "w:p");
      const text = textFrom(nodes).trim();
      const properties = nodes.find((n) => "w:pPr" in n);
      const styleNode = properties && children(properties, "w:pPr")
        .find((n) => "w:pStyle" in n);
      const style = (styleNode?.[":@"] as Node | undefined)?.["@_w:val"];
      if (text) blocks.push({
        type: "paragraph", text,
        ...(typeof style === "string" ? { style } : {}),
      });
    } else if ("w:tbl" in block) {
      const rows = children(block, "w:tbl")
        .filter((n) => "w:tr" in n)
        .map((row) =>
          children(row, "w:tr")
            .filter((n) => "w:tc" in n)
            .map((cell) =>
              children(cell, "w:tc")
                .filter((n) => "w:p" in n)
                .map((p) => textFrom(children(p, "w:p")))
                .join("\n")
                .trim(),
            ),
        );
      tables.push(rows);
      blocks.push({ type: "table", rows });
      warnings.push(
        "原文含表格，已保留单元格数据；合并单元格与复杂版式需对照原件确认。",
      );
    }
  }
  const raw_text = blocks
    .map((b) =>
      b.type === "paragraph"
        ? b.text
        : b.rows.map((r) => r.join("\t")).join("\n"),
    )
    .join("\n\n");
  if (!raw_text.trim())
    throw new ContentError("DOCX 未提取到文字（扫描图片文档暂不支持 OCR）");
  const extracted = extractDocxFields(blocks, filename);
  return {
    raw_text,
    blocks,
    tables,
    title: extracted.fields.title_zh,
    fields: extracted.fields,
    warnings: [...new Set([...warnings, ...extracted.warnings])],
  };
}
// Normalize labels only; article text and unconfirmed claims stay unchanged.
function normalizedDocxLabel(label: string): string {
  return label.normalize("NFKC").trim()
    .replace(/^#{1,6}\s+/, "")
    .replace(/[*_`]/g, "")
    .replace(/^(?:\d+[.、)]|[一二三四五六七八九十]+[、.)])\s*/u, "")
    .replace(/[：:]$/, "")
    .replace(/\s+/g, "")
    .toLowerCase();
}
export function extractDocxFields(
  blocks: ParsedDocx["blocks"],
  filename: string,
) {
  const labels = new Map(Object.entries({
    标题: "title_zh",
    中文标题: "title_zh",
    文章标题: "title_zh",
    英文标题: "title_en",
    title: "title_zh",
    title_en: "title_en",
    分类: "category_zh",
    文章分类: "category_zh",
    中文分类: "category_zh",
    所属分类: "category_zh",
    所属类别: "category_zh",
    文章类别: "category_zh",
    摘要: "summary_zh",
    文章摘要: "summary_zh",
    中文摘要: "summary_zh",
    英文摘要: "summary_en",
    概要: "summary_zh",
    正文: "content_zh",
    文章正文: "content_zh",
    中文正文: "content_zh",
    内容: "content_zh",
    英文正文: "content_en",
    seo标题: "seo_title",
    "seo title": "seo_title",
    seo描述: "seo_description",
    "seo description": "seo_description",
    关键词: "keywords",
    关键字: "keywords",
    keywords: "keywords",
    图片提示词: "image_prompt",
    配图提示词: "image_prompt",
    配图建议: "image_suggestions",
    图片建议: "image_suggestions",
    适合配图建议: "image_suggestions",
    文章配图建议: "image_suggestions",
    内链建议: "internal_links",
    内部链接: "internal_links",
    内部链接建议: "internal_links",
    文章内链建议: "internal_links",
  }).map(([label, field]) => [normalizedDocxLabel(label), field]));
  const sourceOnlyLabels = new Set([
    "参考资料", "参考文献", "参考来源", "references",
    "计划说明", "运营说明", "运营计划", "文章运营建议",
  ]);
  const scalarFields = new Set([
    "title_zh", "title_en", "category_zh", "keywords",
    "seo_title", "seo_description",
  ]);
  const tableFields = new Set([
    "content_zh", "content_en", "image_suggestions", "internal_links",
  ]);
  const fields: Record<string, string> = {},
    warnings: string[] = [],
    unlabelled: string[] = [];
  let current = "",
    explicitBody = false,
    bodySeen = false,
    titleCount = 0;
  const append = (field: string, text: string) => {
    if (text) fields[field] = [fields[field], text].filter(Boolean).join("\n\n");
  };
  const begin = (field: string, value: string) => {
    if (current === "__extra_article") return;
    if (field === "title_zh" && ++titleCount > 1) {
      warnings.push(
        "检测到多个文章标题，单次导入仅建立第一篇工作稿；其余文章保留原文，请拆分文件后导入。",
      );
      current = "__extra_article";
      return;
    }
    current = field;
    if (field === "content_zh") explicitBody = true;
    if (field.startsWith("content_")) bodySeen = true;
    append(field, value);
  };
  const read = (line: string, style?: string, continuation = false) => {
    if (current === "__extra_article") return;
    const heading = line.trim().replace(/^#{1,6}\s+/, "")
      .replace(/\s+#+$/, "").replace(/^\*\*(.*)\*\*$/s, "$1");
    const m = heading.match(/^([^：:]{1,60})[：:]\s*(.*)$/s);
    const label = normalizedDocxLabel(m ? m[1] : heading);
    const field = labels.get(label);
    if (field) {
      // A closing bold marker can follow the colon: **所属分类：** 技术文章.
      let value = m ? m[2].trim() : "";
      if (m && m[1].trim().startsWith("**") && !m[1].trim().endsWith("**"))
        value = value.replace(/^\*\*\s*/, "");
      begin(field, value);
    } else if (sourceOnlyLabels.has(label)) {
      current = "__source_only";
    } else if (current === "__source_only") {
      // Retained in raw_text; never manufacture a field for operational notes.
      return;
    } else if (
      /^(?:title|标题)$/i.test((style || "").replace(/[\s_-]/g, "")) ||
      (!bodySeen && !fields.title_zh && !unlabelled.length && (
        /^(?:heading1|标题1)$/i.test((style || "").replace(/[\s_-]/g, "")) ||
        /^#\s+\S/.test(line.trim())
      ))
    ) {
      // Title is an article marker; Heading1 inside the body is only a subheading.
      begin("title_zh", heading);
    } else if (current && (!scalarFields.has(current) || !fields[current] || continuation)) {
      append(current, line);
    } else {
      unlabelled.push(line);
      if (unlabelled.length > 1 || fields.title_zh) bodySeen = true;
    }
  };
  for (const block of blocks) {
    if (block.type === "paragraph") {
      const lines = block.text.split("\n").filter((line) => line.trim());
      lines.forEach((line, index) => read(line, index === 0 ? block.style : undefined, index > 0));
    } else {
      if (current === "__extra_article" || current === "__source_only") continue;
      // Fully labelled tables may follow the body; advice tables belong to their section.
      const metadata = !["image_suggestions", "internal_links"].includes(current) && block.rows.length > 0 && block.rows.every(
        (row) =>
          row.length === 2 &&
          labels.has(normalizedDocxLabel(row[0])),
      );
      if (metadata) {
        const previous = current;
        for (const row of block.rows)
          read(`${row[0].replace(/[：:]$/, "")}：${row[1]}`);
        if (previous.startsWith("content_") && current !== "__extra_article")
          current = previous;
      } else if (tableFields.has(current))
        append(current, block.rows.map((row) => row.join("\t")).join("\n"));
      else
        unlabelled.push(block.rows.map((row) => row.join("\t")).join("\n"));
    }
  }
  if (!fields.title_zh) {
    fields.title_zh = (
      unlabelled.shift() || filename.replace(/\.(?:md\.)?docx$/i, "")
    ).slice(0, 200);
    warnings.push("未识别明确标题标识，采用首段或文件名，请核对。");
  }
  if (!explicitBody) {
    fields.content_zh = unlabelled.join("\n\n");
    warnings.push(
      "未识别正文标识，按标题后的未标识段落建立正文；计划说明与复杂文章结构请人工分段。",
    );
  }
  if (!fields.content_zh?.trim())
    warnings.push("未识别中文正文，请从原文人工整理；不能提交空正文审核。");
  if (fields.category_zh && !CATEGORIES[fields.category_zh]) {
    warnings.push(
      `未识别分类“${fields.category_zh}”，已留空，请选择规定分类。`,
    );
    fields.category_zh = "";
  }
  fields.category_en = CATEGORIES[fields.category_zh || ""] || "";
  if (fields.keywords)
    fields.keywords = JSON.stringify(
      fields.keywords
        .split(/[,，;；、\n]+/)
        .map((v) => v.trim())
        .filter(Boolean),
    );
  for (const field of ["image_suggestions", "internal_links"])
    if (fields[field])
      fields[field] = JSON.stringify(
        fields[field]
          .split(/[;；\n]+/)
          .map((v) => v.trim())
          .filter(Boolean),
      );
  for (const field of [
    "title_en",
    "category_zh",
    "summary_zh",
    "summary_en",
    "content_en",
    "seo_title",
    "seo_description",
    "image_prompt",
  ])
    if (!fields[field])
      warnings.push(`未提取 ${field}，保持为空，请按需补齐。`);
  return { fields, warnings };
}
export function sourceKeyConfigured(secret?: string): boolean {
  if (!secret) return false;
  if (/^[0-9a-fA-F]{64}$/.test(secret)) return true;
  try {
    return Uint8Array.from(atob(secret)).length === 32;
  } catch {
    return false;
  }
}
export async function fileHash(bytes: Uint8Array): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return [...new Uint8Array(hash)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
async function sourceKey(secret: string) {
  if (!secret)
    throw new ContentError(
      "请配置持久 CONTENT_SOURCE_ENCRYPTION_KEY（32字节 hex 或 base64）",
      503,
    );
  let key: Uint8Array;
  try {
    key = /^[0-9a-fA-F]{64}$/.test(secret)
      ? Uint8Array.from(secret.match(/../g)!, (v) => parseInt(v, 16))
      : Uint8Array.from(atob(secret), (c) => c.charCodeAt(0));
  } catch {
    throw new ContentError("CONTENT_SOURCE_ENCRYPTION_KEY 格式无效", 503);
  }
  if (key.length !== 32)
    throw new ContentError(
      "CONTENT_SOURCE_ENCRYPTION_KEY 必须为32字节 hex 或 base64",
      503,
    );
  return crypto.subtle.importKey(
    "raw",
    key as BufferSource,
    { name: "AES-GCM" },
    false,
    ["encrypt", "decrypt"],
  );
}
export async function encryptSource(
  bytes: Uint8Array,
  secret: string,
): Promise<Uint8Array> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    await sourceKey(secret),
    bytes as BufferSource,
  );
  const payload = new Uint8Array(1 + iv.length + ciphertext.byteLength);
  payload[0] = 1;
  payload.set(iv, 1);
  payload.set(new Uint8Array(ciphertext), 13);
  return payload;
}
export async function decryptSource(
  bytes: Uint8Array,
  secret: string,
): Promise<ArrayBuffer> {
  if (bytes[0] !== 1 || bytes.length < 30)
    throw new ContentError("源文件格式损坏", 500);
  return crypto.subtle.decrypt(
    { name: "AES-GCM", iv: bytes.slice(1, 13) },
    await sourceKey(secret),
    bytes.slice(13),
  );
}
