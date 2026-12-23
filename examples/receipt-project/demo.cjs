'use strict';
const stage = require('./stage.js');
const next = require('./next.js');
const assert = require('node:assert/strict');

// Synthetic examples only. This program cannot submit, retry or cancel a job.
const saved = {stored:true}, taken = {...saved,taken:true}, reply = {...taken,reply:true};
const records = [
  ['本地保存', saved, '本机已保存', '核对本机接单'],
  ['下游无回件', taken, '送达待核', '仅对账，不重发'],
  ['已有回件', reply, '回件待验', '核对原件并复核'],
  ['复核不同意', {...reply,review:'reject'}, '复核退回', '按退回意见修订'],
  ['复核通过', {...reply,review:'approve'}, '验收通过', '核对落盘结果'],
  ['取消后迟到', {...reply,review:'approve',cancelled:true}, '已取消', '保持取消'],
  ['回件矛盾', {...reply,conflict:true}, '记录待核', '核对原始记录'],
  ['没有保存证据', {review:'approve'}, '未落盘', '核对保存'],
  ['格式未知', null, '记录待核', '核对原始记录'],
];
for (const [label,item,status,action] of records) {
  const result=stage(item);
  assert.equal(result,status,label);
  assert.equal(next(result),action,label);
  console.log(label+'：'+result+' → '+action);
}
console.log('PASS '+records.length+' 个本机样例，未访问用户数据或外部服务。');
