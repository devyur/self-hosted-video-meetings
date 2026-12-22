import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig, type ConfigSource } from './config.js';

const windows: Omit<ConfigSource, 'env'> = {
  platform: 'win32',
  homedir: 'C:\\Users\\Some One',
  cwd: 'C:\\work',
};
const linux: Omit<ConfigSource, 'env'> = {
  platform: 'linux',
  homedir: '/home/someone',
  cwd: '/work',
};

describe('loadConfig defaults', () => {
  it('uses ports 8443 and 8444 and %LOCALAPPDATA%\\VideoMeetings on Windows', () => {
    const config = loadConfig({
      ...windows,
      env: { LOCALAPPDATA: 'C:\\Users\\Some One\\AppData\\Local' },
    });
    expect(config).toEqual({
      participantPort: 8443,
      hostPort: 8444,
      dataDir: 'C:\\Users\\Some One\\AppData\\Local\\VideoMeetings',
    });
  });

  it('falls back to <home>\\AppData\\Local\\VideoMeetings when LOCALAPPDATA is unset or empty', () => {
    const expected = 'C:\\Users\\Some One\\AppData\\Local\\VideoMeetings';
    expect(loadConfig({ ...windows, env: {} }).dataDir).toBe(expected);
    expect(loadConfig({ ...windows, env: { LOCALAPPDATA: '' } }).dataDir).toBe(expected);
  });

  it('uses <home>/.local/share/video-meetings on other systems', () => {
    expect(loadConfig({ ...linux, env: {} })).toEqual({
      participantPort: 8443,
      hostPort: 8444,
      dataDir: '/home/someone/.local/share/video-meetings',
    });
    expect(loadConfig({ ...linux, platform: 'darwin', env: {} }).dataDir).toBe(
      '/home/someone/.local/share/video-meetings',
    );
  });

  it('ignores unrelated variables', () => {
    const config = loadConfig({
      ...linux,
      env: { PORT: '3000', HOST: '0.0.0.0', MEETINGS_HOST: '0.0.0.0', MEETINGS_BIND: '0.0.0.0' },
    });
    expect(config).toEqual(loadConfig({ ...linux, env: {} }));
  });
});

describe('loadConfig overrides', () => {
  it('reads the three MEETINGS_ variables', () => {
    const config = loadConfig({
      ...windows,
      env: {
        MEETINGS_PARTICIPANT_PORT: '9000',
        MEETINGS_HOST_PORT: '9001',
        MEETINGS_DATA_DIR: 'D:\\meetings',
      },
    });
    expect(config).toEqual({ participantPort: 9000, hostPort: 9001, dataDir: 'D:\\meetings' });
  });

  it('treats empty values as unset', () => {
    const config = loadConfig({
      ...linux,
      env: { MEETINGS_PARTICIPANT_PORT: '', MEETINGS_HOST_PORT: '', MEETINGS_DATA_DIR: '' },
    });
    expect(config).toEqual(loadConfig({ ...linux, env: {} }));
  });

  it('resolves a relative data folder against the current folder', () => {
    expect(loadConfig({ ...windows, env: { MEETINGS_DATA_DIR: 'data' } }).dataDir).toBe(
      'C:\\work\\data',
    );
    expect(loadConfig({ ...windows, env: { MEETINGS_DATA_DIR: '..\\data' } }).dataDir).toBe(
      'C:\\data',
    );
    expect(loadConfig({ ...linux, env: { MEETINGS_DATA_DIR: 'data/x' } }).dataDir).toBe(
      '/work/data/x',
    );
  });

  it('accepts a data folder with spaces', () => {
    expect(
      loadConfig({ ...windows, env: { MEETINGS_DATA_DIR: 'C:\\Users\\Some One\\meetings data' } })
        .dataDir,
    ).toBe('C:\\Users\\Some One\\meetings data');
    expect(loadConfig({ ...windows, env: { MEETINGS_DATA_DIR: 'meetings data' } }).dataDir).toBe(
      'C:\\work\\meetings data',
    );
    expect(loadConfig({ ...linux, env: { MEETINGS_DATA_DIR: '/srv/meetings data' } }).dataDir).toBe(
      '/srv/meetings data',
    );
  });

  it('accepts the edges of the port range', () => {
    const config = loadConfig({
      ...linux,
      env: { MEETINGS_PARTICIPANT_PORT: '1', MEETINGS_HOST_PORT: '65535' },
    });
    expect(config.participantPort).toBe(1);
    expect(config.hostPort).toBe(65535);
  });
});

describe('loadConfig errors', () => {
  const badPorts = ['abc', '0', '-1', '65536', '8443.5', ' 8443x', ' 8443', '1e3', '0x50'];

  for (const variable of ['MEETINGS_PARTICIPANT_PORT', 'MEETINGS_HOST_PORT']) {
    for (const bad of badPorts) {
      it(`rejects ${variable}="${bad}", naming the variable and the value`, () => {
        const load = () => loadConfig({ ...linux, env: { [variable]: bad } });
        expect(load).toThrow(ConfigError);
        expect(load).toThrow(variable);
        expect(load).toThrow(`"${bad}"`);
      });
    }
  }

  it('rejects the same port for participant and host', () => {
    const load = () =>
      loadConfig({ ...linux, env: { MEETINGS_PARTICIPANT_PORT: '9000', MEETINGS_HOST_PORT: '9000' } });
    expect(load).toThrow(ConfigError);
    expect(load).toThrow(/must differ/);
  });

  it('rejects a participant port that equals the default host port', () => {
    expect(() => loadConfig({ ...linux, env: { MEETINGS_PARTICIPANT_PORT: '8444' } })).toThrow(
      /must differ/,
    );
  });
});
