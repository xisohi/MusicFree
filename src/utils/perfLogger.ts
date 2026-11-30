import RNFS from "react-native-fs";

/**
 * 启动耗时打点
 *
 * console.log 的日志在 Release 包里只能通过 logcat 看到，车机上不方便取；
 * 这里额外把打点追加写入应用私有目录
 * (/sdcard/Android/data/包名/files/startup.log)，用文件管理器或 adb pull 即可取出。
 * 写入异步执行，失败静默忽略，不阻塞启动。
 */
export const jsBootTime = Date.now();

const LOG_FILE = `${RNFS.ExternalDirectoryPath}/startup.log`;
// 再写一份到公共存储，方便车机上用文件管理器直接拷出来（需要有存储权限）
const PUBLIC_LOG_FILE = `${RNFS.ExternalStorageDirectoryPath}/MusicFreeStartup.log`;

let fileInited: Promise<void> | null = null;
let publicInited = false;

function appendLine(line: string) {
    try {
        if (!fileInited) {
            const header = `==== 启动 ${new Date().toISOString()} ====\n`;
            fileInited = RNFS.writeFile(LOG_FILE, header, "utf8").catch(() => {});
        }
        fileInited
            .then(() => RNFS.appendFile(LOG_FILE, line + "\n", "utf8"))
            .catch(() => {});
    } catch {
        // 静默失败，不能影响启动
    }
    try {
        if (!publicInited) {
            publicInited = true;
            // 每次启动覆盖，只保留最近一次
            RNFS.writeFile(
                PUBLIC_LOG_FILE,
                `==== 启动 ${new Date().toISOString()} ====\n${line}\n`,
                "utf8",
            ).catch(() => {});
        } else {
            RNFS.appendFile(PUBLIC_LOG_FILE, line + "\n", "utf8").catch(() => {});
        }
    } catch {
        // 无权限时忽略
    }
}

/** 全局打点：同时输出到 console 与 startup.log */
export function perfMark(label: string) {
    const elapsed = Date.now() - jsBootTime;
    console.log(`[${label}] ${elapsed}ms`);
    appendLine(`${Date.now()} | +${elapsed}ms | ${label}`);
}

export interface IPerfLogger {
    mark: (label?: string) => void;
}

export function perfLogger(): IPerfLogger {
    const origin = Date.now();
    let last = origin;

    return {
        mark(label?: string) {
            const now = Date.now();
            const step = now - last;
            const total = now - origin;
            last = now;
            perfMark(`${label || "log"} | 阶段 ${step}ms | 累计 ${total}ms`);
        },
    };
}
