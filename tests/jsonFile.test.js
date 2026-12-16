import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { MISSING, readJsonFile, writeJsonFile } from '../src/jsonFile.js';
import { getVoiceBatch, saveVoiceBatch } from '../src/lab/labStore.js';

async function withTempDir(fn) {
  const dir = await mkdtemp(path.join(tmpdir(), 'json-file-'));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('文件不存在返回 fallback，MISSING 哨兵可区分「不存在」与「内容是 null」', async () => {
  await withTempDir(async dir => {
    const file = path.join(dir, 'none.json');
    assert.deepEqual(await readJsonFile(file, []), []);
    assert.equal(await readJsonFile(file, null), null);
    assert.equal(await readJsonFile(file, MISSING), MISSING);

    const nullFile = path.join(dir, 'null.json');
    await writeJsonFile(nullFile, null);
    assert.equal(await readJsonFile(nullFile, MISSING), null);
  });
});

test('内容被截断时读取会重试，恢复后能拿到完整数据', async () => {
  await withTempDir(async dir => {
    const file = path.join(dir, 'truncated.json');
    await writeJsonFile(file, { ok: 1 });
    await writeFile(file, '', 'utf-8'); // 模拟被中断写坏的空文件
    setTimeout(() => { writeJsonFile(file, { ok: 2 }).catch(() => {}); }, 40);
    const value = await readJsonFile(file, null);
    assert.equal(value.ok, 2);
  });
});

test('一直损坏时抛出带文件名的明确错误', async () => {
  await withTempDir(async dir => {
    const file = path.join(dir, 'broken.json');
    await writeFile(file, '{"cases":[', 'utf-8');
    await assert.rejects(() => readJsonFile(file, null), /broken\.json/);
  });
});

test('写入是原子的：读取方永远不会读到空文件 / 半截内容', async () => {
  await withTempDir(async dir => {
    const file = path.join(dir, 'atomic.json');
    const payload = {
      cases: Array.from({ length: 300 }, (_, i) => ({
        id: i,
        text: '超声所见：子宫大小 30乘22乘18mm，肌层回声欠均匀，余肌层见多枚低回声结节。'
      }))
    };
    let writing = true;
    const writer = (async () => {
      while (writing) await writeJsonFile(file, payload);
    })();

    const samples = [];
    const deadline = Date.now() + 300;
    while (Date.now() < deadline) {
      samples.push(await readJsonFile(file, null)); // 读到半截内容会在这里抛错
    }
    writing = false;
    await writer;

    const complete = samples.filter(Boolean);
    assert.ok(complete.length > 20, `成功读取次数过少：${complete.length}/${samples.length}`);
    for (const sample of complete) {
      assert.equal(sample.cases?.length, 300, '读到了不完整的批次内容');
    }
    // 原子写入不应留下临时文件
    const leftovers = (await readdir(dir)).filter(name => name.endsWith('.tmp'));
    assert.deepEqual(leftovers, []);
  });
});

test('口述批次在「后台重写」与「前端轮询读取」并发时不报 JSON 解析错误', async () => {
  await withTempDir(async dataDir => {
    const cases = Array.from({ length: 200 }, (_, i) => ({
      id: `case-${i}`,
      sourceRow: i + 2,
      finalReport: '超声所见：子宫大小 30乘22乘18mm，肌层回声欠均匀。',
      voiceText: '超声所见子宫大小30乘22乘18毫米，肌层回声欠均匀',
      status: '成功'
    }));
    const batchId = 'voice-concurrent';
    let writing = true;
    const writer = (async () => {
      while (writing) {
        await saveVoiceBatch(dataDir, { id: batchId, name: '并发测试', cases });
      }
    })();

    const observed = [];
    const deadline = Date.now() + 300;
    while (Date.now() < deadline) {
      // 读不到文件会返回 null；读到半截内容会抛 "Unexpected end of JSON input"
      observed.push(await getVoiceBatch(dataDir, batchId));
    }
    writing = false;
    await writer;

    const complete = observed.filter(Boolean);
    assert.ok(complete.length > 10, `成功读取次数过少：${complete.length}/${observed.length}`);
    assert.ok(complete.every(item => item.cases.length === 200),
      '并发读取时读到了空文件 / 不完整内容');
  });
});
