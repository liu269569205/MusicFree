import type { IConfig } from '@/core/config';

/** 由 app 组合根注入：本模块不直连其它 core 模块 */
export interface SongBackupDeps {
    config: IConfig;
    /** 下载目录真相源（与下载器、文件索引同一处） */
    getDownloadDir: () => string;
    /** 恢复落盘后通知文件索引重扫，数字角标才会跟上 */
    onFilesChanged?: () => void;
}

/** 一次传输的实时进度 */
export interface SongBackupProgress {
    /** 已完成数（含失败项，不含重复项） */
    done: number;
    /** 本次待传总数（进度条分母；重复项不计入） */
    total: number;
    /** 扫描到的全部文件数：备份=本地，恢复=远端 */
    all: number;
    /** 当前正在传的文件名 */
    name: string;
    uploaded: number;
    downloaded: number;
    /** 去重跳过数（不占进度条） */
    skipped: number;
    failed: number;
    /** 最近一次失败原因，供进度面板回显 */
    error?: string;
    /** 已传输字节（滑动窗口速度计用） */
    transferredBytes: number;
    /** 待传输总字节，0 表示未知 */
    totalBytes: number;
    /** 实时速度（字节/秒） */
    speed: number;
    direction: 'upload' | 'download';
}

export interface SongBackupResult {
    /** 扫描到的全部文件数：备份=本地，恢复=远端 */
    all: number;
    total: number;
    uploaded: number;
    downloaded: number;
    skipped: number;
    failed: number;
    /** 用户主动取消：UI 不报错 */
    cancelled: boolean;
}

/** 任务单例：同类重复点击直接复用，异类先取消旧的 */
export interface SongBackupTask {
    readonly type: 'backup' | 'restore';
    readonly promise: Promise<SongBackupResult>;
    readonly progress: SongBackupProgress;
    subscribe(listener: (progress: SongBackupProgress) => void): () => void;
    cancel(): void;
}

/** 面板里临时填写的连接信息；测试连接用当前输入，不等于已保存 */
export interface SongBackupCredentials {
    url: string;
    username: string;
    password: string;
    /** 远端目录；空串回落到默认值 */
    path?: string;
}

export interface SongBackupConnectionResult {
    ok: boolean;
    /** 远端目录里的文件数（目录不存在为 0） */
    count?: number;
    message?: string;
}
