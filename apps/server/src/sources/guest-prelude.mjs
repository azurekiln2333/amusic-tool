/**
 * QuickJS guest 侧预置库（在 guest 内求值，不是 Node 模块）。
 *
 * QuickJS 没有 Node 的 Buffer / URLSearchParams / TextEncoder / atob。
 * 这里用**宿主注入的纯函数** `globalThis.__h*` 实现最小兼容层：
 * - 纯数据转换（base64/hex/utf8/md5/aes/random），不涉及文件系统或网络；
 * - 二进制以「latin1 字符串」跨桥（guest 内部仍是 Uint8Array 语义），
 *   只用于小体积的加解密/编码，不用于音频传输。
 *
 * 该字符串由 `guest-host.mjs` 通过 `evalCode` 注入。
 */
export const GUEST_PRELUDE = String.raw`(function (global) {
  'use strict';

  var H = function (name) { return global[name]; };

  // ---- latin1 <-> bytes -------------------------------------------------
  function l1ToBytes(l1) {
    var out = new Uint8Array(l1.length);
    for (var i = 0; i < l1.length; i++) out[i] = l1.charCodeAt(i) & 0xff;
    return out;
  }
  function bytesToL1(bytes) {
    var s = '';
    var chunk = 4096;
    for (var i = 0; i < bytes.length; i += chunk) {
      var end = Math.min(i + chunk, bytes.length);
      var part = '';
      for (var j = i; j < end; j++) part += String.fromCharCode(bytes[j]);
      s += part;
    }
    return s;
  }

  // ---- Buffer（最小兼容） ------------------------------------------------
  function Buf(bytes) {
    this._b = bytes;
    this.length = bytes.length;
    for (var i = 0; i < bytes.length; i++) this[i] = bytes[i];
  }
  Buf.prototype.toString = function (enc) {
    var e = (enc || 'utf8').toLowerCase();
    if (e === 'base64') return H('__b64enc')(bytesToL1(this._b));
    if (e === 'hex') return H('__hexenc')(bytesToL1(this._b));
    if (e === 'utf8' || e === 'utf-8') return H('__utf8dec')(bytesToL1(this._b));
    if (e === 'binary' || e === 'latin1') return bytesToL1(this._b);
    return H('__utf8dec')(bytesToL1(this._b));
  };
  Buf.prototype.slice = function (a, b) { return new Buf(this._b.slice(a, b)); };
  Buf.prototype.subarray = function (a, b) { return new Buf(this._b.subarray(a, b)); };
  Buf.prototype.equals = function (other) {
    var o = other && other._b ? other._b : other;
    if (!o || o.length !== this._b.length) return false;
    for (var i = 0; i < this._b.length; i++) if (this._b[i] !== o[i]) return false;
    return true;
  };
  Buf.prototype.toJSON = function () { return { type: 'Buffer', data: Array.prototype.slice.call(this._b) }; };

  function Buffer(input, enc) { return Buffer.from(input, enc); }
  Buffer.from = function (input, enc) {
    if (input instanceof Buf) return new Buf(input._b);
    if (typeof input === 'string') {
      var e = (enc || 'utf8').toLowerCase();
      if (e === 'base64') return new Buf(l1ToBytes(H('__b64dec')(input)));
      if (e === 'hex') return new Buf(l1ToBytes(H('__hexdec')(input)));
      return new Buf(l1ToBytes(H('__utf8enc')(input)));
    }
    if (input instanceof Uint8Array || input instanceof ArrayBuffer) {
      return new Buf(input instanceof ArrayBuffer ? new Uint8Array(input) : input);
    }
    if (Array.isArray(input)) return new Buf(Uint8Array.from(input));
    throw new TypeError('Buffer.from 不支持该输入');
  };
  Buffer.alloc = function (n) { return new Buf(new Uint8Array(n)); };
  Buffer.isBuffer = function (x) { return x instanceof Buf; };
  Buffer.concat = function (list) {
    var total = 0;
    for (var i = 0; i < list.length; i++) total += list[i].length;
    var out = new Uint8Array(total);
    var off = 0;
    for (var k = 0; k < list.length; k++) { out.set(list[k]._b, off); off += list[k].length; }
    return new Buf(out);
  };
  Buffer.byteLength = function (s, enc) { return Buffer.from(s, enc).length; };

  // ---- atob / btoa ------------------------------------------------------
  global.atob = function (b64) { return H('__b64dec')(b64); };
  global.btoa = function (l1) { return H('__b64enc')(l1); };

  // ---- TextEncoder / TextDecoder ---------------------------------------
  function TextEncoder() {}
  TextEncoder.prototype.encode = function (str) { return l1ToBytes(H('__utf8enc')(str)); };
  function TextDecoder() {}
  TextDecoder.prototype.decode = function (bytes) {
    return H('__utf8dec')(bytesToL1(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)));
  };

  // ---- URLSearchParams（最小实现） -------------------------------------
  function URLSearchParams(init) {
    this._m = [];
    var self = this;
    if (typeof init === 'string') {
      if (init.charAt(0) === '?') init = init.slice(1);
      if (init) init.split('&').forEach(function (pair) {
        if (!pair) return;
        var i = pair.indexOf('=');
        var k = i < 0 ? pair : pair.slice(0, i);
        var v = i < 0 ? '' : pair.slice(i + 1);
        self._m.push([decodeURIComponent(k.replace(/\+/g, ' ')), decodeURIComponent(v.replace(/\+/g, ' '))]);
      });
    } else if (init && typeof init === 'object') {
      Object.keys(init).forEach(function (k) { self._m.push([String(k), String(init[k])]); });
    }
  }
  URLSearchParams.prototype.append = function (k, v) { this._m.push([String(k), String(v)]); };
  URLSearchParams.prototype.set = function (k, v) {
    var key = String(k);
    for (var i = 0; i < this._m.length; i++) if (this._m[i][0] === key) this._m.splice(i, 1);
    this._m.push([key, String(v)]);
  };
  URLSearchParams.prototype.get = function (k) {
    for (var i = 0; i < this._m.length; i++) if (this._m[i][0] === String(k)) return this._m[i][1];
    return null;
  };
  URLSearchParams.prototype.has = function (k) { return this.get(k) !== null; };
  URLSearchParams.prototype.getAll = function (k) {
    var out = [];
    for (var i = 0; i < this._m.length; i++) if (this._m[i][0] === String(k)) out.push(this._m[i][1]);
    return out;
  };
  URLSearchParams.prototype.delete = function (k) {
    var key = String(k);
    this._m = this._m.filter(function (p) { return p[0] !== key; });
  };
  URLSearchParams.prototype.toString = function () {
    return this._m.map(function (p) {
      return encodeURIComponent(p[0]) + '=' + encodeURIComponent(p[1]);
    }).join('&');
  };

  // ---- crypto（宿主纯函数） --------------------------------------------
  var cryptoImpl = {
    md5: function (input) {
      var l1 = typeof input === 'string' ? H('__utf8enc')(input) : bytesToL1(input._b || input);
      return H('__md5')(l1);
    },
    randomBytes: function (n) { return new Buf(l1ToBytes(H('__rand')(n))); },
    aesEncrypt: function (data, mode, key, iv) {
      var d = typeof data === 'string' ? H('__utf8enc')(data) : bytesToL1(data._b || data);
      var k = typeof key === 'string' ? H('__utf8enc')(key) : bytesToL1(key._b || key);
      var v = iv == null ? '' : (typeof iv === 'string' ? H('__utf8enc')(iv) : bytesToL1(iv._b || iv));
      return new Buf(l1ToBytes(H('__aesEncrypt')(d, String(mode || 'aes-128-cbc'), k, v)));
    },
    aesDecrypt: function (data, mode, key, iv) {
      var d = typeof data === 'string' ? H('__utf8enc')(data) : bytesToL1(data._b || data);
      var k = typeof key === 'string' ? H('__utf8enc')(key) : bytesToL1(key._b || key);
      var v = iv == null ? '' : (typeof iv === 'string' ? H('__utf8enc')(iv) : bytesToL1(iv._b || iv));
      return new Buf(l1ToBytes(H('__aesDecrypt')(d, String(mode || 'aes-128-cbc'), k, v)));
    },
    sha256: function (input) {
      var l1 = typeof input === 'string' ? H('__utf8enc')(input) : bytesToL1(input._b || input);
      return H('__sha256')(l1);
    },
  };

  global.Buffer = Buffer;
  global.TextEncoder = TextEncoder;
  global.TextDecoder = TextDecoder;
  global.URLSearchParams = URLSearchParams;
  global.__Buffer = Buffer;
  global.__cryptoImpl = cryptoImpl;
  global.__bytesToL1 = bytesToL1;
  global.__l1ToBytes = l1ToBytes;
})(globalThis);
`;
