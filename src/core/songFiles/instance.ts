/**
 * songFiles 单例的 live-binding 独立成文件：hooks 需要读它，而 index 又要 re-export hooks，
 * 分开避免 index ↔ hooks 的模块环
 */
import type { SongFiles } from './songFiles';

/** 裸对象 live-binding；由 app/container 装配 */
export let songFiles: SongFiles;

/** 仅供 app/container 调用：装配 songFiles 单例 */
export function provideSongFiles(instance: SongFiles): void {
    songFiles = instance;
}
