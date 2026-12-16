import test from 'node:test';
import assert from 'node:assert/strict';
import { parseLsofWxpPorts, parseWindowsWxpPorts } from '../scripts/copilotProbe.mjs';

test('parseLsofWxpPorts 提取 WxP 监听端口并去重排序', () => {
  const sample = [
    'WxPClient 1024 user   12u  IPv4 0x1234  0t0  TCP 127.0.0.1:16843 (LISTEN)',
    'node      2048 user   15u  IPv4 0x5678  0t0  TCP 127.0.0.1:3456 (LISTEN)',
    'WxPClient 1024 user   13u  IPv4 0x1235  0t0  TCP 127.0.0.1:16254 (LISTEN)',
    'WxPClient 1024 user   14u  IPv4 0x1236  0t0  TCP 127.0.0.1:16254 (LISTEN)'
  ].join('\n');
  assert.deepEqual(parseLsofWxpPorts(sample), [16254, 16843]);
});

test('parseWindowsWxpPorts 兼容英文 LISTENING 与中文 侦听 输出', () => {
  const tasklistCsv = [
    '"System Idle Process","0","Services","0","8 K"',
    '"WxPClient.exe","4512","Console","1","45,678 K"',
    '"wxp_tunnel.exe","7788","Console","1","12,000 K"',
    '"node.exe","9900","Console","1","30,000 K"'
  ].join('\r\n');

  const netstatOut = [
    '活动连接',
    '',
    '  协议  本地地址          外部地址        状态           PID',
    '  TCP    127.0.0.1:16843        0.0.0.0:0              LISTENING       4512',
    '  TCP    127.0.0.1:16254        0.0.0.0:0              侦听            7788',
    '  TCP    127.0.0.1:15445        0.0.0.0:0              ESTABLISHED     4512',
    '  TCP    127.0.0.1:3456         0.0.0.0:0              LISTENING       9900',
    '  TCP    [::1]:16900            [::]:0                 侦听            4512'
  ].join('\r\n');

  assert.deepEqual(parseWindowsWxpPorts(tasklistCsv, netstatOut), [16254, 16843, 16900]);
  assert.deepEqual(parseWindowsWxpPorts('"node.exe","9900","Console","1","30 K"', netstatOut), []);
});
