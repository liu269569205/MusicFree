/**
 * 「已下载库里记着、盘上却没有这个文件」的核验
 *
 * 已下载库只在 `localMusic` 广播删除时摘记录；文件被文件管理器删掉、清理工具清过下载目录、
 * 换机只拷了库没拷文件之后，库里仍留着一条指着不存在文件的完成记录。
 * 不核盘的话：入队判重按库说「已拥有」不再下，而列表角标按目录扫描是 0——
 * 用户看到的就是「这首没下载、也没有同名文件，可它就是不下」
 *
 * 单独成文件：`download/index.ts` 贴着 600 行上限，这段异步核验放外面才不挤爆它
 */
import { exists } from '@dr.pogodin/react-native-fs';

/**
 * 核实这条「已拥有」是否还成立：文件确实不在了才调 `enqueue` 补下
 *
 * 探不了盘（桥故障 / 卷未挂载）按「还在」处理——宁可漏下，不乱重下；
 * `isQueued` 挡的是核验期间别人已经把它排进队列的情形
 */
export function requeueIfOwnedFileMissing(opts: {
    path: string;
    isQueued: () => boolean;
    enqueue: () => void;
}): void {
    exists(opts.path)
        .then(present => {
            if (!present && !opts.isQueued()) {
                opts.enqueue();
            }
        })
        .catch(() => undefined);
}
