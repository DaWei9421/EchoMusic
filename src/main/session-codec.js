/* 桌面端会话凭据编解码（纯逻辑，便于单元测试）
 * 加密格式：{ enc: true, data: base64(safeStorage.encryptString(json)) }
 * 兼容旧格式：{ enc: false, data: {...} } 或直接明文 session 对象，读取后由调用方迁移。
 */
function createSessionCodec(crypto) {
  const api = crypto || {};
  function isEncryptionAvailable() {
    try { return !!(api.isEncryptionAvailable && api.isEncryptionAvailable()); } catch (e) { return false; }
  }
  function encode(obj) {
    const data = (obj && typeof obj === 'object') ? obj : {};
    if (isEncryptionAvailable()) {
      try {
        const enc = api.encryptString(JSON.stringify(data));
        return { enc: true, data: Buffer.from(enc).toString('base64') };
      } catch (e) { /* 加密失败时回退到旧格式，保证登录态仍可保存 */ }
    }
    return { enc: false, data: data };
  }
  function decode(raw) {
    if (!raw || typeof raw !== 'object') {
      return { data: null, encrypted: false, needsMigration: false };
    }
    if (raw.enc === true && raw.data) {
      if (!isEncryptionAvailable()) {
        return { data: null, encrypted: true, needsMigration: false, error: '系统密钥存储不可用，无法解密已有会话' };
      }
      try {
        const buf = Buffer.from(String(raw.data), 'base64');
        const txt = api.decryptString(buf);
        const data = JSON.parse(txt);
        return { data: data && typeof data === 'object' ? data : null, encrypted: true, needsMigration: false };
      } catch (e) {
        return { data: null, encrypted: true, needsMigration: false, error: '会话凭据解密失败' };
      }
    }
    if (raw.enc === false) {
      const data = (raw.data && typeof raw.data === 'object') ? raw.data : null;
      return { data: data, encrypted: false, needsMigration: !!data };
    }
    // 更早期直接写入的明文 session 对象
    if (raw.cookie || raw.anon || raw.profile) {
      return { data: raw, encrypted: false, needsMigration: true };
    }
    return { data: null, encrypted: false, needsMigration: false };
  }
  return {
    encode: encode,
    decode: decode,
    isEncryptionAvailable: isEncryptionAvailable,
  };
}

module.exports = { createSessionCodec };
