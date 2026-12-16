import crypto from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { metaValidateSchema, validateSchema } from './jsonSchema.js';

export async function computeFileStats(filePath) {
  const buf = await readFile(filePath);
  const text = buf.toString('utf8');
  return {
    bytes: buf.length,
    chars: [...text].length,
    sha256: crypto.createHash('sha256').update(buf).digest('hex'),
    text
  };
}

/**
 * 从 Markdown 中提取 fenced ```json 代码块；若传 sectionHeadingRegex，仅收集该章节内的代码块。
 */
export function extractMarkdownJsonBlocks(markdownText, sectionHeadingRegex = null) {
  const lines = String(markdownText || '').replace(/\r\n/g, '\n').split('\n');
  const blocks = [];
  let inTargetSection = !sectionHeadingRegex;
  let targetSectionLevel = 0;
  let currentHeading = '';
  let inFence = false;
  let fenceLang = '';
  let fenceStartLine = 0;
  let fenceLines = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!inFence) {
      const headingMatch = line.match(/^(#{1,6})\s+(.+?)\s*$/);
      if (headingMatch) {
        const level = headingMatch[1].length;
        const title = headingMatch[2].trim();
        currentHeading = title;
        if (sectionHeadingRegex) {
          if (sectionHeadingRegex.test(title)) {
            inTargetSection = true;
            targetSectionLevel = level;
          } else if (inTargetSection && level <= targetSectionLevel) {
            inTargetSection = false;
          }
        }
        continue;
      }
      const openMatch = line.match(/^```(\w*)\s*$/);
      if (openMatch) {
        inFence = true;
        fenceLang = openMatch[1].toLowerCase();
        fenceStartLine = i + 1;
        fenceLines = [];
      }
    } else {
      if (/^```\s*$/.test(line)) {
        if (inTargetSection && fenceLang === 'json') {
          const raw = fenceLines.join('\n').trim();
          let parsed = null;
          let parseError = '';
          try {
            parsed = JSON.parse(raw);
          } catch (err) {
            parseError = err.message;
          }
          blocks.push({
            heading: currentHeading,
            startLine: fenceStartLine,
            raw,
            parsed,
            parseError
          });
        }
        inFence = false;
        fenceLang = '';
        fenceLines = [];
      } else {
        fenceLines.push(line);
      }
    }
  }
  return blocks;
}

export async function validateRepository(repoRoot) {
  const manifestPath = path.join(repoRoot, 'manifest.json');
  const manifestRaw = await readFile(manifestPath, 'utf8');
  const manifest = JSON.parse(manifestRaw);
  const activeVersion = manifest.active_version;
  const versionInfo = manifest.versions?.[activeVersion];

  const errors = [];
  if (!versionInfo) {
    return {
      ok: false,
      activeVersion,
      checksumChecks: [],
      schemaMeta: { valid: false, errors: [`manifest.json 缺少 active_version=${activeVersion}`] },
      cleanExamples: [],
      generationExamples: [],
      errors: [`manifest.json 缺少 active_version=${activeVersion}`]
    };
  }

  const artifacts = versionInfo.artifacts || {};
  const checksumChecks = [];
  const fileTexts = {};

  for (const [key, artifact] of Object.entries(artifacts)) {
    if (!artifact?.path) continue;
    const fullPath = path.join(repoRoot, artifact.path);
    try {
      const stats = await computeFileStats(fullPath);
      fileTexts[key] = stats.text;
      const bytesMatch = stats.bytes === artifact.bytes;
      const charsMatch = stats.chars === artifact.chars;
      const shaMatch = stats.sha256 === artifact.sha256;
      const ok = bytesMatch && charsMatch && shaMatch;
      if (!ok) {
        errors.push(`校验和不一致 (${artifact.path}): bytes=${stats.bytes}/${artifact.bytes}, chars=${stats.chars}/${artifact.chars}, sha256=${stats.sha256.slice(0, 12)}/${String(artifact.sha256).slice(0, 12)}`);
      }
      checksumChecks.push({
        key,
        path: artifact.path,
        ok,
        bytesMatch,
        charsMatch,
        shaMatch,
        actual: { bytes: stats.bytes, chars: stats.chars, sha256: stats.sha256 },
        expected: { bytes: artifact.bytes, chars: artifact.chars, sha256: artifact.sha256 }
      });
    } catch (err) {
      errors.push(`无法读取受控文件 ${artifact.path}: ${err.message}`);
      checksumChecks.push({ key, path: artifact.path, ok: false, error: err.message });
    }
  }

  let schemaObj = null;
  let schemaMeta = { valid: false, errors: ['缺少 schema 文件'] };
  if (fileTexts.schema) {
    try {
      schemaObj = JSON.parse(fileTexts.schema);
      schemaMeta = metaValidateSchema(schemaObj);
      if (!schemaMeta.valid) {
        errors.push(...schemaMeta.errors.map(e => `Schema 元校验失败: ${e}`));
      }
    } catch (err) {
      schemaMeta = { valid: false, errors: [`Schema JSON 解析失败: ${err.message}`] };
      errors.push(`Schema JSON 解析失败: ${err.message}`);
    }
  } else {
    errors.push('manifest 中缺少 schema 产物');
  }

  const cleanExamples = [];
  if (fileTexts.clean) {
    const blocks = extractMarkdownJsonBlocks(fileTexts.clean, /^二、正例/);
    if (blocks.length < 4) {
      errors.push(`clean 正例 JSON 数量不足（期望 ≥ 4，实际 ${blocks.length}）`);
    }
    for (const block of blocks) {
      if (block.parseError) {
        errors.push(`clean 正例 (${block.heading} L${block.startLine}) JSON 解析失败: ${block.parseError}`);
        cleanExamples.push({ heading: block.heading, startLine: block.startLine, ok: false, errors: [block.parseError] });
        continue;
      }
      if (schemaObj) {
        const res = validateSchema(schemaObj, block.parsed);
        if (!res.valid) {
          errors.push(`clean 正例 (${block.heading} L${block.startLine}) 未通过 Schema 校验: ${res.errors.map(e => `${e.path}: ${e.message}`).join('；')}`);
        }
        cleanExamples.push({
          heading: block.heading,
          startLine: block.startLine,
          ok: res.valid,
          errors: res.errors.map(e => `${e.path}: ${e.message}`)
        });
      }
    }
  }

  const generationExamples = [];
  if (fileTexts.generation) {
    const blocks = extractMarkdownJsonBlocks(fileTexts.generation, /^三、渲染示例/);
    if (!blocks.length) {
      errors.push('generation 渲染示例未找到 JSON 代码块');
    }
    for (const block of blocks) {
      if (block.parseError) {
        errors.push(`generation 示例 (L${block.startLine}) JSON 解析失败: ${block.parseError}`);
        generationExamples.push({ heading: block.heading, startLine: block.startLine, ok: false, errors: [block.parseError] });
        continue;
      }
      const exErrors = [];
      if (!block.parsed || typeof block.parsed !== 'object' || Array.isArray(block.parsed)) {
        exErrors.push('示例输出不是 JSON 对象');
      } else {
        if (typeof block.parsed.findings !== 'string' || !block.parsed.findings.trim()) {
          exErrors.push('findings 必须为非空字符串');
        }
        if (typeof block.parsed.conclusion !== 'string') {
          exErrors.push('conclusion 必须为字符串');
        }
        if (typeof block.parsed.thinkOut !== 'string') {
          exErrors.push('thinkOut 必须为字符串');
        }
      }
      if (exErrors.length) {
        errors.push(`generation 示例 (L${block.startLine}) 校验失败: ${exErrors.join('；')}`);
      }
      generationExamples.push({
        heading: block.heading,
        startLine: block.startLine,
        ok: exErrors.length === 0,
        errors: exErrors
      });
    }
  }

  return {
    ok: errors.length === 0,
    activeVersion,
    checksumChecks,
    schemaMeta,
    cleanExamples,
    generationExamples,
    errors
  };
}

export async function updateManifestChecksums(repoRoot, targetVersion = null) {
  const manifestPath = path.join(repoRoot, 'manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  const version = targetVersion || manifest.active_version;
  const versionInfo = manifest.versions?.[version];
  if (!versionInfo) throw new Error(`manifest.json 不存在版本 ${version}`);

  const updated = [];
  for (const [key, artifact] of Object.entries(versionInfo.artifacts || {})) {
    if (!artifact?.path) continue;
    const stats = await computeFileStats(path.join(repoRoot, artifact.path));
    artifact.bytes = stats.bytes;
    artifact.chars = stats.chars;
    artifact.sha256 = stats.sha256;
    updated.push({ key, path: artifact.path, bytes: stats.bytes, chars: stats.chars, sha256: stats.sha256 });
  }
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  return { version, updated };
}
