'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSessionCodec } = require('../src/main/session-codec.js');

function fakeCrypto(available) {
  return {
    isEncryptionAvailable: () => available,
    encryptString: s => Buffer.from('ENC:' + s, 'utf8'),
    decryptString: b => {
      const s = Buffer.from(b).toString('utf8');
      if (!s.startsWith('ENC:')) throw new Error('bad cipher');
      return s.slice(4);
    },
  };
}

test('加密可用：写入 enc:true 并可还原，无需迁移', () => {
  const codec = createSessionCodec(fakeCrypto(true));
  const session = { cookie: 'MUSIC_U=abc', profile: { nickname: '测试' } };
  const encoded = codec.encode(session);
  assert.equal(encoded.enc, true);
  assert.equal(typeof encoded.data, 'string');
  assert.ok(!JSON.stringify(encoded).includes('MUSIC_U'));
  const decoded = codec.decode(encoded);
  assert.deepEqual(decoded.data, session);
  assert.equal(decoded.encrypted, true);
  assert.equal(decoded.needsMigration, false);
});

test('系统密钥存储不可用：退回 enc:false，读取时标记需要迁移', () => {
  const codec = createSessionCodec(fakeCrypto(false));
  const session = { cookie: 'MUSIC_U=abc' };
  const encoded = codec.encode(session);
  assert.equal(encoded.enc, false);
  assert.deepEqual(encoded.data, session);
  const decoded = codec.decode(encoded);
  assert.deepEqual(decoded.data, session);
  assert.equal(decoded.encrypted, false);
  assert.equal(decoded.needsMigration, true);
});

test('旧版明文格式迁移识别', () => {
  const codec = createSessionCodec(fakeCrypto(true));
  const legacyWrapped = { enc: false, data: { cookie: 'MUSIC_U=old' } };
  const d1 = codec.decode(legacyWrapped);
  assert.deepEqual(d1.data, legacyWrapped.data);
  assert.equal(d1.needsMigration, true);

  const legacyRaw = { cookie: 'MUSIC_U=raw', anon: 'MUSIC_A=x' };
  const d2 = codec.decode(legacyRaw);
  assert.deepEqual(d2.data, legacyRaw);
  assert.equal(d2.needsMigration, true);
  assert.equal(codec.isEncryptionAvailable(), true);
});

test('加密数据在无密钥环境或解密失败时返回空数据与错误', () => {
  const codecOn = createSessionCodec(fakeCrypto(true));
  const encoded = codecOn.encode({ cookie: 'MUSIC_U=abc' });

  const codecOff = createSessionCodec(fakeCrypto(false));
  const d1 = codecOff.decode(encoded);
  assert.equal(d1.data, null);
  assert.ok(d1.error);

  const bad = { enc: true, data: Buffer.from('not-encrypted').toString('base64') };
  const d2 = codecOn.decode(bad);
  assert.equal(d2.data, null);
  assert.ok(d2.error);
  assert.equal(codecOn.decode(null).data, null);
});
