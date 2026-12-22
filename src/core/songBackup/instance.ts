/** live-binding 单独成文件，避免 index ↔ widgets 的模块环 */
import type { SongBackup } from './songBackup';

export let songBackup: SongBackup;

/** 仅供 app/container 调用 */
export function provideSongBackup(instance: SongBackup): void {
    songBackup = instance;
}
