/**
 * 本地下载文件索引公共入口（barrel）
 *
 * 实现拆在 songFiles.ts：instance / hooks 从实现文件取类型，避免 index ↔ instance 回环
 * （depcruise 的 no-circular 会把「barrel re-export + 反向 type import」判成环）
 */
export {
    SongFiles,
    type SongFilesDeps,
    type SongFileOverrideSource,
} from './songFiles';
export type { SongFileEntry } from '@/utils/songFileMatch';
export { songFiles, provideSongFiles } from './instance';
export { useSongFileCount } from './hooks';
