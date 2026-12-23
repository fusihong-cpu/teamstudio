'use strict';

// A suggestion for a human reader, never a network or dispatch instruction.
module.exports = function next(status) {
  switch (status) {
    case '已取消': return '保持取消';
    case '未落盘': return '核对保存';
    case '本机已保存': return '核对本机接单';
    case '送达待核': return '仅对账，不重发';
    case '回件待验': return '核对原件并复核';
    case '复核退回': return '按退回意见修订';
    case '验收通过': return '核对落盘结果';
    default: return '核对原始记录';
  }
};
