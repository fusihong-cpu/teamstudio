'use strict';

// Offline, explicit evidence only. A local receipt is not provider approval.
module.exports = function stage(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return '记录待核';
  if (record.cancelled === true) return '已取消';
  if (record.conflict === true) return '记录待核';
  if (record.stored !== true) return '未落盘';
  if (record.taken !== true) return '本机已保存';
  if (record.reply !== true) return '送达待核';
  if (record.review === 'reject') return '复核退回';
  return record.review === 'approve' ? '验收通过' : '回件待验';
};
