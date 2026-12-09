/**
 * 本地歌曲的歌词落到同目录同名 `.lrc`：路径推导规则，以及两档覆盖策略
 *
 * 自动搜到的词只在缺文件时写，用户手动关联的词直接覆盖——覆盖档必须真的盖掉旧词，
 * 否则下次播放本地插件读到的还是旧文件，关联等于没生效
 */
import { exists, writeFile } from '@dr.pogodin/react-native-fs';

import { siblingLrcPath, writeSiblingLrc } from './fileStore';

import type { IMediaMeta } from '@/core/mediaMeta';
import type { MusicItem } from '@/types';

jest.mock('../../infra/paths', () => ({ lyricDir: '/base/lyric' }));
jest.mock('@dr.pogodin/react-native-fs', () => ({
    exists: jest.fn(),
    mkdir: jest.fn(),
    moveFile: jest.fn(),
    readDir: jest.fn(),
    readFile: jest.fn(),
    stat: jest.fn(),
    touch: jest.fn(),
    unlink: jest.fn(),
    writeFile: jest.fn(),
}));
jest.mock('./legacyCache', () => ({ removeLegacyLyricCache: async () => {} }));

const mockExists = jest.mocked(exists);
const mockWriteFile = jest.mocked(writeFile);

const ITEM = { platform: 'local', id: '1' } as unknown as MusicItem;

/** 扫描入库后 mediaMeta 记得的本地路径 */
function metaWith(path: string): IMediaMeta {
    return {
        getLocalFiles: () => [{ path }],
    } as unknown as IMediaMeta;
}

const NO_LOCAL: IMediaMeta = {
    getLocalFiles: () => [],
} as unknown as IMediaMeta;

beforeEach(() => {
    jest.clearAllMocks();
    mockExists.mockResolvedValue(false);
    mockWriteFile.mockResolvedValue(undefined);
});

describe('siblingLrcPath', () => {
    it('同目录同名换扩展名', () => {
        expect(siblingLrcPath('/storage/udisk/a.mp3')).toBe(
            '/storage/udisk/a.lrc',
        );
    });

    it('文件名里的多个点取最后一个，目录里的点不参与', () => {
        expect(siblingLrcPath('/storage/udisk.v2/a.b.flac')).toBe(
            '/storage/udisk.v2/a.b.lrc',
        );
    });

    it('没有扩展名时直接接 .lrc', () => {
        expect(siblingLrcPath('/storage/udisk/untitled')).toBe(
            '/storage/udisk/untitled.lrc',
        );
    });

    it('file:// 剥掉前缀后照常推导', () => {
        expect(siblingLrcPath('file:///storage/udisk/a.mp3')).toBe(
            '/storage/udisk/a.lrc',
        );
    });

    it('content:// 之类不猜落点', () => {
        expect(siblingLrcPath('content://com.android/a.mp3')).toBeNull();
    });

    it('相对路径不猜落点', () => {
        expect(siblingLrcPath('a.mp3')).toBeNull();
    });
});

describe('writeSiblingLrc', () => {
    it('自动搜到的词：目录里没有同名 .lrc 时写入', async () => {
        const mine = metaWith('/storage/udisk/a.mp3');

        await expect(
            writeSiblingLrc(ITEM, { rawLrc: '[00:01.00]词' }, mine, {
                overwrite: false,
            }),
        ).resolves.toBe(true);
        expect(mockWriteFile).toHaveBeenCalledWith(
            '/storage/udisk/a.lrc',
            '[00:01.00]词',
            'utf8',
        );
    });

    it('自动搜到的词：已有同名 .lrc 时不碰用户文件', async () => {
        mockExists.mockResolvedValue(true);

        await expect(
            writeSiblingLrc(
                ITEM,
                { rawLrc: '[00:01.00]词' },
                metaWith('/storage/udisk/a.mp3'),
                { overwrite: false },
            ),
        ).resolves.toBe(false);
        expect(mockWriteFile).not.toHaveBeenCalled();
    });

    it('手动关联的词：已有文件也覆盖，并把译文接在后面', async () => {
        mockExists.mockResolvedValue(true);

        await expect(
            writeSiblingLrc(
                ITEM,
                { rawLrc: '[00:01.00]词', translation: 'word' },
                metaWith('/storage/udisk/a.mp3'),
                { overwrite: true },
            ),
        ).resolves.toBe(true);
        expect(mockWriteFile).toHaveBeenCalledWith(
            '/storage/udisk/a.lrc',
            '[00:01.00]词\nword',
            'utf8',
        );
    });

    it('mediaMeta 没记路径时退回曲目自带的本地锚点', async () => {
        const item = {
            platform: 'local',
            id: '2',
            url: 'file:///storage/udisk/b.mp3',
        } as unknown as MusicItem;

        await expect(
            writeSiblingLrc(item, { rawLrc: '[00:01.00]词' }, NO_LOCAL, {
                overwrite: false,
            }),
        ).resolves.toBe(true);
        expect(mockWriteFile).toHaveBeenCalledWith(
            '/storage/udisk/b.lrc',
            '[00:01.00]词',
            'utf8',
        );
    });

    it('没有词 / 没有路径都不写', async () => {
        await expect(
            writeSiblingLrc(ITEM, null, metaWith('/storage/udisk/a.mp3'), {
                overwrite: true,
            }),
        ).resolves.toBe(false);
        await expect(
            writeSiblingLrc(ITEM, { rawLrc: '   ' }, metaWith('/a.mp3'), {
                overwrite: true,
            }),
        ).resolves.toBe(false);
        await expect(
            writeSiblingLrc(ITEM, { rawLrc: '[00:01.00]词' }, NO_LOCAL, {
                overwrite: true,
            }),
        ).resolves.toBe(false);
        expect(mockWriteFile).not.toHaveBeenCalled();
    });

    it('写失败只返回 false，不抛', async () => {
        mockWriteFile.mockRejectedValue(new Error('EACCES'));

        await expect(
            writeSiblingLrc(
                ITEM,
                { rawLrc: '[00:01.00]词' },
                metaWith('/storage/udisk/a.mp3'),
                { overwrite: false },
            ),
        ).resolves.toBe(false);
    });
});