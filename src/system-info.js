'use strict';

/**
 * 汇总运行环境信息写入启动日志，方便排查不同 Windows 版本（如 Win10 / Win11）
 * 上出现的探针、任务栏或通知问题。
 */
function describeSystem({ platform = process.platform, release = '', arch = process.arch, electron = '' } = {}) {
  const parts = [platform || 'unknown'];
  const version = String(release || '').trim();
  if (version) {
    parts.push(`kernel=${version}`);
    if (platform === 'win32') {
      const build = Number(version.split('.')[2]);
      if (Number.isFinite(build)) {
        if (build >= 22000) parts.push('Windows 11');
        else parts.push('Windows 10');
      }
    }
  }
  if (arch) parts.push(`arch=${arch}`);
  if (electron) parts.push(`electron=${electron}`);
  return parts.join(' ');
}

module.exports = { describeSystem };
