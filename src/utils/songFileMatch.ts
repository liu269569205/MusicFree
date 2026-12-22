/**
 * 下载目录文件与歌曲的匹配（纯函数、无 IO）
 *
 * 两代下载器命名并存：
 *  - 1.0.x：`歌名 - 歌手.ext`（落在当前下载目录）
 *  - 0.6.x：`[music]源@id@歌名@歌手.ext`（旧下载器可能落在上级目录、带目录名做前缀）
 * 以及用户自己拷贝进来的「只有歌名」的文件。匹配一律按「文件名（去扩展名）是否包含规范化后的歌名」，
 * 归为宽匹配（loose）：数字角标 / 文件面板本来就该把这些候选都列出来让用户自己挑。
 */

/** 下载目录里面对匹配有意义的一份文件 */
export interface SongFileEntry {
    /** 磁盘上的完整文件名（含扩展名） */
    fullName: string;
    /** 裸路径（不带 file://） */
    path: string;
    /** 字节大小；拿不到时为 0 */
    size: number;
}

/** 视为音频的扩展名（与 0.6.x 本地扫描支持的类型一致，另补常见无损 / 容器） */
const AUDIO_EXTENSIONS = [
    '.mp3',
    '.flac',
    '.m4a',
    '.aac',
    '.wav',
    '.ogg',
    '.oga',
    '.opus',
    '.ape',
    '.wma',
    '.mp4',
    '.dsf',
    '.dff',
    '.aif',
    '.aiff',
    '.alac',
    '.mka',
] as const;

/** 文件名（含扩展名）是不是音频；大小写不敏感 */
export function isAudioFileName(name: string): boolean {
    const lower = name.toLowerCase();
    return AUDIO_EXTENSIONS.some(ext => lower.endsWith(ext));
}

/** 去掉音频扩展名（只去最后一个已知扩展名） */
export function stripAudioExtension(name: string): string {
    const lower = name.toLowerCase();
    const ext = AUDIO_EXTENSIONS.find(e => lower.endsWith(e));
    return ext ? name.slice(0, name.length - ext.length) : name;
}

/**
 * 规范化用于比较的文本：
 * 文件名 / 歌名里非法字符与空白统一成单个空格、转小写（英文歌名大小写不敏感）
 */
export function normalizeSongText(value: unknown): string {
    if (typeof value !== 'string') {
        return '';
    }
    return (
        value
            // eslint-disable-next-line no-control-regex -- 控制字符是有意消毒目标
            .replace(/[/\\:*?"<>|\u0000-\u001f]/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
            .toLowerCase()
    );
}

/**
 * 宽匹配：从下载目录文件里挑出与这首歌可能对应的全部文件（保序）
 *
 * - 去扩展名后的文件名包含完整歌名即算命中（兼容 `歌名 - 歌手`、`源@id@歌名@歌手`、只有歌名）
 * - 单字歌名（如「爱」）太容易误匹配：必须同时包含歌手才收
 * - 歌名为空 → 不匹配任何文件
 */
export function looseMatchSongFiles(
    files: readonly SongFileEntry[],
    song: { title?: unknown; artist?: unknown },
): SongFileEntry[] {
    const title = normalizeSongText(song.title);
    if (!title) {
        return [];
    }
    const artist = normalizeSongText(song.artist);
    const tooShort = title.length < 2;
    if (tooShort && !artist) {
        return [];
    }
    const out: SongFileEntry[] = [];
    for (const file of files) {
        if (!isAudioFileName(file.fullName)) {
            continue;
        }
        const base = normalizeSongText(stripAudioExtension(file.fullName));
        if (!base.includes(title)) {
            continue;
        }
        if (tooShort && !base.includes(artist)) {
            continue;
        }
        out.push(file);
    }
    return out;
}
