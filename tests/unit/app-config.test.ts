import { describe, expect, it } from 'vitest';
import { appConfigFromEnv } from '../../src/server/app';
import { parseServiceTokenIds } from '../../src/server/auth';

describe('appConfigFromEnv', () => {
  it('ACCESS_SERVICE_TOKEN_IDS をカンマ区切りで読み、空白と空要素を落とす', () => {
    expect(parseServiceTokenIds(' svc-1 , svc-2 ,, svc-1 ')).toEqual(['svc-1', 'svc-2']);
    expect(parseServiceTokenIds(undefined)).toEqual([]);
    expect(parseServiceTokenIds('')).toEqual([]);
    expect(parseServiceTokenIds('   ,  , ')).toEqual([]);

    const config = appConfigFromEnv({
      AUTH_MODE: 'access',
      ACCESS_TEAM_DOMAIN: 'test-team.cloudflareaccess.com',
      ACCESS_AUD: 'aud',
      ACCESS_SERVICE_TOKEN_IDS: 'svc-smoke-1, svc-smoke-2',
      APP_VERSION: '1.2.3',
      APP_COMMIT: 'abc1234',
    });
    expect(config.accessServiceTokenIds).toEqual(['svc-smoke-1', 'svc-smoke-2']);
    expect(config.appVersion).toBe('1.2.3');
    expect(config.appCommit).toBe('abc1234');
  });

  it('ACCESS_SERVICE_TOKEN_IDS / APP_VERSION / APP_COMMIT が未設定なら既定値にする', () => {
    const config = appConfigFromEnv({});
    expect(config.accessServiceTokenIds).toEqual([]);
    expect(config.appVersion).toBe('dev');
    expect(config.appCommit).toBe('unknown');
    // 既存の設定読み取りは変えない
    expect(config.authMode).toBe('password');
    expect(config.appEnv).toBe('local');
  });
});
