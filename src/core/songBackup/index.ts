export {
    SongBackup,
    SongBackupNotConfiguredError,
    isSongBackupCancelled,
} from './songBackup';
export type {
    SongBackupConnectionResult,
    SongBackupCredentials,
    SongBackupDeps,
    SongBackupProgress,
    SongBackupResult,
    SongBackupTask,
} from './types';

/** 单例 live-binding；由 app/container 装配 */
export { songBackup, provideSongBackup } from './instance';
