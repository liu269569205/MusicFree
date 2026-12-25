/**
 * 换源原地替换（PlayQueue.replaceItem）：保下标与原始名次、不留同曲两份
 */
import { PlayQueue } from './queue';

import type { MusicItem } from '@/types';

function song(id: string, platform = 'p'): MusicItem {
    return { platform, id, title: id } as MusicItem;
}

describe('PlayQueue.replaceItem', () => {
    it('原地替换中间项：下标不变、原始名次不变', () => {
        const q = new PlayQueue();
        const a = song('a');
        const b = song('b');
        const c = song('c');
        q.replace([a, b, c]);
        const orderBefore = q.originalOrder;
        const replacement = song('b', 'other');

        const at = q.replaceItem(b, replacement);

        expect(at).toBe(1);
        expect(q.items).toEqual([a, replacement, c]);
        expect(q.indexOf(replacement)).toBe(1);
        expect(q.indexOf(b)).toBe(-1);
        expect(q.originalOrder).toEqual(orderBefore);
        // 播完这一项仍接着下一首，不再回队首
        expect(q.at(q.nextIndexOf(at)!)).toBe(c);
    });

    it('ref 不在队列：不动队列，返 -1', () => {
        const q = new PlayQueue();
        q.replace([song('a'), song('b')]);

        expect(q.replaceItem(song('x'), song('y'))).toBe(-1);
        expect(q.items.map(i => i.id)).toEqual(['a', 'b']);
    });

    it('新条目已在队列别处：摘掉旧的那份，不留同曲两份', () => {
        const q = new PlayQueue();
        const a = song('a');
        const b = song('b');
        const c = song('c');
        const d = song('d');
        q.replace([a, b, c, d]);

        // 用 d 替换 b：d 原来在 index 3，被摘掉后 b 的下标（1）不变
        const at = q.replaceItem(b, d);

        expect(at).toBe(1);
        expect(q.items).toEqual([a, d, c]);
        expect(q.indexOf(d)).toBe(1);
        expect(q.indexOf(b)).toBe(-1);
    });

    it('同身份替换：更新条目内容、位置不变', () => {
        const q = new PlayQueue();
        const a = song('a');
        q.replace([a]);

        const at = q.replaceItem(a, { ...a, title: '更新' } as MusicItem);

        expect(at).toBe(0);
        expect(q.at(0)?.title).toBe('更新');
    });
});
