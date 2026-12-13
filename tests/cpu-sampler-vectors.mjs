export const cpuVectors = [
  ["busy", { idle: 0, total: 100 }, { idle: 0, total: 200 }, 100],
  ["idle", { idle: 100, total: 100 }, { idle: 200, total: 200 }, 0],
  ["mixed", { idle: 100, total: 200 }, { idle: 140, total: 300 }, 60],
  ["unchanged", { idle: 100, total: 200 }, { idle: 100, total: 200 }, 0],
  ["reset", { idle: 100, total: 200 }, { idle: 40, total: 100 }, 0],
  ["idle reset", { idle: 100, total: 200 }, { idle: 40, total: 300 }, 0],
  ["invalid", { idle: NaN, total: 200 }, { idle: 40, total: 300 }, 0],
  ["infinite", { idle: 0, total: 100 }, { idle: 40, total: Infinity }, 0],
  ["negative", { idle: -1, total: 100 }, { idle: 40, total: 300 }, 0],
  ["idle exceeds delta", { idle: 0, total: 100 }, { idle: 200, total: 250 }, 0],
];
