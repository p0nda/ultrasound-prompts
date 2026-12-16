import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * JSON 数据文件的安全读写。
 *
 * 背景（必读）：
 * 工具是「后台任务持续重写数据文件 + 前端每 2 秒轮询读取同一个文件」的模型。
 * 如果直接用 writeFile 覆盖写入，Node 会先截断文件再写入内容，这两个动作之间
 * 存在一个空窗期；轮询请求恰好落在空窗期里，就会读到空文件 / 半截内容，
 * JSON.parse 抛出 "Unexpected end of JSON input"，接口 500，前端进度条报错中断
 * ——但后台任务其实还在正常跑。
 *
 * 因此这里约定：
 *   - 写入：先写同目录临时文件，再 rename 覆盖（同一文件系统内 rename 是原子操作，
 *     读取方要么读到旧的完整内容，要么读到新的完整内容，绝不会读到半截）。
 *   - 读取：解析失败时短暂重试，兜住历史遗留的非原子写入方 / 外部工具写入。
 */

const RETRY_DELAYS = [0, 25, 75];

/**
 * 文件不存在的哨兵值。
 * 注意：不要用 `undefined` 当 fallback 传进来 —— 显式传 undefined 会触发
 * 默认参数、退化成 null，调用方就无法区分「文件不存在」和「文件内容是 null」。
 */
export const MISSING = Symbol('missing');

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/** 原子写入：临时文件 + rename，保证任何时刻该路径上的文件都是完整的 JSON */
export async function writeJsonFile(file, value, { pretty = true } = {}) {
  await mkdir(path.dirname(file), { recursive: true });
  const body = JSON.stringify(value, null, pretty ? 2 : 0);
  const tmp = `${file}.${process.pid}-${Date.now().toString(36)}.tmp`;
  await writeFile(tmp, body, 'utf-8');
  for (let attempt = 0; attempt < RETRY_DELAYS.length; attempt += 1) {
    try {
      await rename(tmp, file);
      return;
    } catch (error) {
      const retryable = ['EPERM', 'EACCES', 'EBUSY'].includes(error?.code);
      if (!retryable || attempt === RETRY_DELAYS.length - 1) {
        await unlink(tmp).catch(() => {});
        throw error;
      }
      await sleep(RETRY_DELAYS[attempt + 1] || 25);
    }
  }
}

/**
 * 安全读取：文件不存在返回 fallback；内容不完整（被截断）时短重试；
 * 重试仍失败则抛出带文件名的明确错误，便于排查。
 */
export async function readJsonFile(file, fallback = null) {
  let lastError = null;
  for (let attempt = 0; attempt < RETRY_DELAYS.length; attempt += 1) {
    if (RETRY_DELAYS[attempt]) await sleep(RETRY_DELAYS[attempt]);
    let raw;
    try {
      raw = await readFile(file, 'utf-8');
    } catch (error) {
      if (error.code === 'ENOENT') return fallback;
      throw error;
    }
    try {
      return JSON.parse(raw);
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error(`数据文件内容不完整或已损坏：${path.basename(file)}（${lastError?.message || '解析失败'}）`);
}
