import { describe, expect, it } from 'vitest';
import { urlBase64ToUint8Array } from './push';

describe('urlBase64ToUint8Array (khóa VAPID công khai)', () => {
  it('giải mã base64url có/không padding thành đúng byte', () => {
    const key = 'BJ97m9GEu7uRiChaJY7i_dXa6fiZ-H_JYhOYyfZVMSwa9WUa0PwebNLT7ZVa6iefiaVPnAVFu1pzyfDWNL5OzG8';
    const bytes = urlBase64ToUint8Array(key);
    expect(bytes).toBeInstanceOf(Uint8Array);
    expect(bytes.length).toBe(65);
    expect(bytes[0]).toBe(0x04);
    expect(Array.from(bytes.slice(0, 6))).toEqual([0x04, 0x9f, 0x7b, 0x9b, 0xd1, 0x84]);
  });

  it('xử lý chuỗi có ký tự - _ và padding', () => {
    expect(Array.from(urlBase64ToUint8Array('-_8'))).toEqual([0xfb, 0xff]);
    expect(Array.from(urlBase64ToUint8Array('AQID'))).toEqual([1, 2, 3]);
    expect(Array.from(urlBase64ToUint8Array('AQ=='))).toEqual([1]);
  });
});
