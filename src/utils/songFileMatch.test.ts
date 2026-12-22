import {
    isAudioFileName,
    looseMatchSongFiles,
    normalizeSongText,
    stripAudioExtension,
    type SongFileEntry,
} from './songFileMatch';

function file(name: string, dir = '/Download/music'): SongFileEntry {
    return { fullName: name, path: `${dir}/${name}`, size: 1024 };
}

describe('isAudioFileName', () => {
    it('按扩展名（大小写不敏感）识别音频', () => {
        expect(isAudioFileName('a.mp3')).toBe(true);
        expect(isAudioFileName('B.FLAC')).toBe(true);
        expect(isAudioFileName('c.opus')).toBe(true);
        expect(isAudioFileName('cover.jpg')).toBe(false);
        expect(isAudioFileName('part.mp3.part')).toBe(false);
    });
});

describe('normalizeSongText / stripAudioExtension', () => {
    it('去非法字符、压空白、小写', () => {
        expect(normalizeSongText('  Hello: World?  ')).toBe('hello world');
        expect(normalizeSongText(123)).toBe('');
    });
    it('只去已知音频扩展名', () => {
        expect(stripAudioExtension('A - B.flac')).toBe('A - B');
        expect(stripAudioExtension('A - B.mp3.bak')).toBe('A - B.mp3.bak');
    });
});

describe('looseMatchSongFiles', () => {
    const files = [
        file('Reality - Richard Sanderson.mp3'),
        file(
            'music元力QQ@226494371@Reality@Richard Sanderson.mp3',
            '/Download',
        ),
        file('元力QQ@107384@偿还@邓丽君.mp3'),
        file('偿还 - 邓丽君.flac'),
        file('Unrelated - Someone.mp3'),
        file('封面.jpg'),
    ];

    it('1.0 新命名与 0.6 旧命名 / 只有歌名都能匹配到，且不误中无关文件与非音频', () => {
        const reality = looseMatchSongFiles(files, {
            title: 'Reality',
            artist: 'Richard Sanderson',
        });
        expect(reality.map(f => f.fullName)).toEqual([
            'Reality - Richard Sanderson.mp3',
            'music元力QQ@226494371@Reality@Richard Sanderson.mp3',
        ]);
        const repay = looseMatchSongFiles(files, {
            title: '偿还',
            artist: '邓丽君',
        });
        expect(repay).toHaveLength(2);
    });

    it('单字歌名必须同时带歌手，避免误匹配其它文件', () => {
        // 歌名「爱」过短：文件不含歌手则不收
        expect(
            looseMatchSongFiles([file('可爱 - 某人.mp3')], {
                title: '爱',
                artist: '张三',
            }),
        ).toEqual([]);
        expect(
            looseMatchSongFiles([file('爱 - 张三.mp3')], {
                title: '爱',
                artist: '张三',
            }),
        ).toHaveLength(1);
    });

    it('歌名空 / 非字符串不匹配任何文件', () => {
        expect(looseMatchSongFiles(files, { title: '', artist: 'x' })).toEqual(
            [],
        );
        expect(
            looseMatchSongFiles(files, {
                title: { x: 1 } as unknown as string,
                artist: '',
            }),
        ).toEqual([]);
    });
});
