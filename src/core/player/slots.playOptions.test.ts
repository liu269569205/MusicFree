/**
 * 试听开关（PlayOptions.skipLocalFiles）在槽上的生命周期：
 * 只作用于本次装入的 current 槽 → 原样进 resolver；预取的 next 不带；出错重解析仍保留
 * 原生桥被 mock；resolver / cache / queue / hooks 用最小 fake
 */
const mockNative = { playWhenReady: false, stopped: false, state: 'idle' };

jest.mock('@/infra/device', () => ({ os: 'android' }));
jest.mock('@/native/audioEngine', () => ({
    audioEngine: {
        setup: jest.fn(async () => undefined),
        setAudio: jest.fn(async (_item: unknown, autoPlay: boolean) => {
            mockNative.playWhenReady = autoPlay;
            mockNative.stopped = false;
            mockNative.state = autoPlay ? 'playing' : 'paused';
        }),
        setNext: jest.fn(async () => undefined),
        reset: jest.fn(async () => undefined),
        play: jest.fn(async () => undefined),
        pause: jest.fn(async () => undefined),
        stop: jest.fn(async () => {
            mockNative.stopped = true;
            mockNative.state = 'stopped';
        }),
        getPlayWhenReady: jest.fn(
            async () => mockNative.playWhenReady && !mockNative.stopped,
        ),
        getState: jest.fn(async () => mockNative.state),
        seekTo: jest.fn(async () => undefined),
        setRate: jest.fn(async () => undefined),
        setSourceResolver: jest.fn(() => () => undefined),
        onAudioEnd: jest.fn(() => () => undefined),
        onStarted: jest.fn(() => () => undefined),
        onError: jest.fn(() => () => undefined),
        onEmbeddedArtwork: jest.fn(() => () => undefined),
        onRemote: jest.fn(() => () => undefined),
        onStateChange: jest.fn(() => () => undefined),
        onProgress: jest.fn(() => () => undefined),
    },
    AudioErrorCode: {
        Source: 'E_SOURCE',
        Unsupported: 'E_UNSUPPORTED',
        Resolve: 'E_RESOLVE',
        Decode: 'E_DECODE',
        Unknown: 'E_UNKNOWN',
    },
    isStoppedRejection: (e: unknown) =>
        (e as { code?: unknown } | null)?.code === 'E_STOPPED',
    PlaybackState: {
        Idle: 'idle',
        Playing: 'playing',
        Paused: 'paused',
        Stopped: 'stopped',
    },
    RemoteCommand: {
        Next: 'next',
        Prev: 'prev',
        Stop: 'stop',
        Play: 'play',
        Pause: 'pause',
    },
    StreamType: { Progressive: 'progressive', Hls: 'hls', Dash: 'dash' },
}));
// 出错后的延迟跳歌永不结算：只断言「重解析后重新下发」
jest.mock('@/infra/timer', () => ({
    delay: () => new Promise<void>(() => undefined),
}));
// slots → sourceCache → infra/storage 全是原生依赖；slots 只用到其中一个纯函数
jest.mock('./sourceCache', () => ({
    sourceCacheKey: (item: { platform: string; id: string }, quality: string) =>
        `${item.platform}:${item.id}:${quality}`,
}));

import { audioEngine } from '@/native/audioEngine';

import { PlayQueue } from './queue';
import { SlotController } from './slots';
import { RepeatMode } from './types';

import type { SlotHooks } from './slots';
import type { SourceResolver } from './sourceResolver';
import type { AudioItem } from '@/native/audioEngine';
import type { MusicItem } from '@/types';

const engine = audioEngine as jest.Mocked<typeof audioEngine>;

const A = { platform: 'demo', id: 'a', title: '曲 a' } as MusicItem;
const B = { platform: 'demo', id: 'b', title: '曲 b' } as MusicItem;

function makeController(items = [A, B]) {
    const queue = new PlayQueue();
    queue.replace(items);
    const hooks: SlotHooks = {
        getRepeatMode: () => RepeatMode.Queue,
        getPreferredQuality: () => 'standard',
        stopOnError: () => false,
        onCurrentChange: jest.fn(),
        onPlaybackStarted: jest.fn(),
        onEmbeddedArtwork: jest.fn(),
        onStateChange: jest.fn(),
        onProgress: jest.fn(),
        onPauseAfterCurrentChange: jest.fn(),
        onError: jest.fn(),
    };
    const resolve = jest.fn(async (..._args: unknown[]) => ({
        ok: true as const,
        source: {
            source: { url: 'https://demo/a.mp3' },
            streamType: 'progressive',
            quality: 'standard',
        },
    }));
    const controller = new SlotController({
        resolver: {
            resolve,
            similarFallbackEnabled: () => true,
        } as unknown as SourceResolver,
        cache: {
            getStreamType: () => undefined,
            invalidate: jest.fn(),
        } as never,
        queue,
        hooks,
    });
    return { controller, hooks, resolve };
}

/** 原生最近一次拿到的 current 槽 audioItem 或预取下发的 next 槽 audioItem */
function currentAudioItem(): AudioItem {
    const call = engine.setAudio.mock.calls.at(-1);
    if (!call) {
        throw new Error('setAudio 未调用');
    }
    return call[0];
}

/** 本次下发里随 setAudio 一起交给原生的预取 next（没有则回落看 setNext） */
function nextAudioItem(): AudioItem {
    const args = engine.setAudio.mock.calls.at(-1) as unknown[] | undefined;
    const next = (args?.[2] ?? engine.setNext.mock.calls.at(-1)?.[0]) as
        | AudioItem
        | null
        | undefined;
    if (!next) {
        throw new Error('未下发 next 槽');
    }
    return next;
}

/** 模拟原生来要某槽的音源；返回本次传给 resolver 的选项 */
async function pullOptions(
    resolve: jest.Mock,
    audioItem: AudioItem,
): Promise<unknown> {
    const pull = engine.setSourceResolver.mock.calls.at(-1)?.[0];
    await pull?.(audioItem);
    for (let i = 0; i < 30; i++) {
        await Promise.resolve();
    }
    return resolve.mock.calls.at(-1)?.[2];
}

/** 模拟原生给当前曲报错 */
async function failCurrent(code: string): Promise<void> {
    const onError = engine.onError.mock.calls.at(-1)?.[0] as
        | ((error: { code: string; item: AudioItem }) => void)
        | undefined;
    onError?.({ code, item: currentAudioItem() });
    for (let i = 0; i < 30; i++) {
        await Promise.resolve();
    }
}

beforeEach(() => {
    jest.clearAllMocks();
    Object.assign(mockNative, {
        playWhenReady: false,
        stopped: false,
        state: 'idle',
    });
});

describe('SlotController 试听开关', () => {
    it('play 带 skipLocalFiles：本次 current 槽原样传给 resolver', async () => {
        const { controller, resolve } = makeController();
        await controller.setup();
        await controller.play(A, { skipLocalFiles: true });

        expect(await pullOptions(resolve, currentAudioItem())).toMatchObject({
            skipLocalFiles: true,
            allowSimilarFallback: true,
        });
    });

    it('普通播放不带：current 槽跳过本地文件为否', async () => {
        const { controller, resolve } = makeController();
        await controller.setup();
        await controller.play(A);

        expect(await pullOptions(resolve, currentAudioItem())).toMatchObject({
            skipLocalFiles: undefined,
        });
    });

    it('预取的 next 槽不继承：队列下一首照旧本地优先', async () => {
        const { controller, resolve } = makeController();
        await controller.setup();
        await controller.play(A, { skipLocalFiles: true });

        expect(await pullOptions(resolve, nextAudioItem())).toMatchObject({
            skipLocalFiles: undefined,
        });
    });

    it('出错重解析重建槽仍保留开关：不会退回播本地同名文件', async () => {
        const { controller, resolve } = makeController();
        await controller.setup();
        await controller.play(A, { skipLocalFiles: true });
        const first = currentAudioItem();

        await failCurrent('E_SOURCE'); // 同插件重解析一次

        const rebuilt = currentAudioItem();
        expect(rebuilt.slotId).not.toBe(first.slotId);
        expect(await pullOptions(resolve, rebuilt)).toMatchObject({
            skipLocalFiles: true,
        });
    });
});
