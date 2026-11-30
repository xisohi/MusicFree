import "react-native-get-random-values";

import { getCurrentDialog, showDialog } from "@/components/dialogs/useDialog.ts";
import { ImgAsset } from "@/constants/assetsConst";
import { emptyFunction, localPluginHash, supportLocalMediaType } from "@/constants/commonConst";
import pathConst from "@/constants/pathConst";
import Config from "@/core/appConfig";
import downloader, { DownloadFailReason, DownloaderEvent } from "@/core/downloader";
import LocalMusicSheet from "@/core/localMusicSheet";
import lyricManager from "@/core/lyricManager";
import musicHistory from "@/core/musicHistory";
import MusicSheet from "@/core/musicSheet";
import PluginManager from "@/core/pluginManager";
import Theme from "@/core/theme";
import TrackPlayer from "@/core/trackPlayer";
import NativeUtils from "@/native/utils";
import { checkAndCreateDir } from "@/utils/fileUtils";
import delay from "@/utils/delay";
import { errorLog, trace } from "@/utils/log";
import { IPerfLogger, perfLogger, perfMark } from "@/utils/perfLogger";
import PersistStatus from "@/utils/persistStatus";
import Toast from "@/utils/toast";
import * as SplashScreen from "expo-splash-screen";
import {  Linking, Platform } from "react-native";
import { PERMISSIONS, check, request } from "react-native-permissions";
import RNTrackPlayer, { AppKilledPlaybackBehavior, Capability } from "react-native-track-player";
import i18n from "@/core/i18n";
import bootstrapAtom from "./bootstrap.atom";
import { getDefaultStore } from "jotai";


/**
 * 插件加载完成的信号：
 * 插件改为后台加载后，语音助手/第三方通过 musicfree://play 拉起播放时，
 * 插件可能还没加载完，这里让它等一下（最多 20 秒），避免搜不到歌。
 */
let resolvePluginsReady: () => void = emptyFunction;
const pluginsReady = new Promise<void>(resolve => {
    resolvePluginsReady = resolve;
});

// 依赖管理
PluginManager.injectDependencies(Config);musicHistory.injectDependencies(Config);
TrackPlayer.injectDependencies(Config, musicHistory, PluginManager);
downloader.injectDependencies(Config, PluginManager);
lyricManager.injectDependencies(TrackPlayer, Config, PluginManager);
MusicSheet.injectDependencies(Config);


async function bootstrapImpl() {
    await SplashScreen.preventAutoHideAsync()
        .then(result =>
            console.log(
                `SplashScreen.preventAutoHideAsync() succeeded: ${result}`,
            ),
        )
        .catch(console.warn); // it's good to explicitly catch and inspect any error
    const logger = perfLogger();
    perfMark("bootstrap 开始");
    // 1. 检查权限
    if (Platform.OS === "android" && Platform.Version >= 30) {
        const hasPermission = await NativeUtils.checkStoragePermission();
        if (
            !hasPermission &&
            !PersistStatus.get("app.skipBootstrapStorageDialog")
        ) {
            showDialog("CheckStorage");
        }
    } else {
        const [readStoragePermission, writeStoragePermission] =
            await Promise.all([
                check(PERMISSIONS.ANDROID.READ_EXTERNAL_STORAGE),
                check(PERMISSIONS.ANDROID.WRITE_EXTERNAL_STORAGE),
            ]);
        if (
            !(
                readStoragePermission === "granted" &&
                writeStoragePermission === "granted"
            )
        ) {
            await request(PERMISSIONS.ANDROID.READ_EXTERNAL_STORAGE);
            await request(PERMISSIONS.ANDROID.WRITE_EXTERNAL_STORAGE);
        }
    }
    logger.mark("权限检查完成");

    // 2. 数据初始化
    /** 初始化路径 */
    await setupFolder();
    trace("文件夹初始化完成");
    logger.mark("文件夹初始化完成");



    // 加载配置
    await Promise.all([
        Config.setup().then(() => {
            logger.mark("Config");
        }),
        MusicSheet.setup().then(() => {
            logger.mark("MusicSheet");
        }),
        musicHistory.setup().then(() => {
            logger.mark("musicHistory");
        }),
    ]);
    trace("配置初始化完成");
    logger.mark("配置初始化完成");

    // 初始化默认插件订阅地址（仅首次启动，不覆盖用户已有设置）
    try {
        if (!PersistStatus.get("app.defaultSubscribeInitialized")) {
            const currentSubscribe = Config.getConfig("plugin.subscribeUrl");
            if (!currentSubscribe) {
                Config.setConfig(
                    "plugin.subscribeUrl",
                    JSON.stringify([
                        {
                            name: "星辉音源",
                            url: "https://xhys.xisohi.dpdns.org/MusicFree/XHMusic.json",
                        },
                    ]),
                );
            }
            PersistStatus.set("app.defaultSubscribeInitialized", true);
        }
    } catch {
        // 静默失败，不影响启动
    }

    // 首屏渲染只需要主题和语言，插件、播放器、本地音乐都很耗时，
    // 不再让它们阻塞开屏：先把界面显示出来，这些工作交给后台
    Theme.setup();
    trace("主题初始化完成");
    logger.mark("主题初始化完成");

    i18n.setup();
    logger.mark("语言模块初始化完成");

    perfMark("首屏就绪，隐藏开屏");
    // 等一帧再隐藏开屏，避免露出空白
    await new Promise<void>(resolve =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
    await SplashScreen.hideAsync().catch(emptyFunction);

    // 链接/Intent 监听立即注册（语音助手 musicfree://play 依赖它）
    extraMakeup();

    backgroundInit(logger);
}

/** 不算首屏必需的初始化：插件 → 播放器 → 本地音乐/其它补充逻辑 */
function backgroundInit(logger: IPerfLogger) {
    // 本地音乐扫描与插件加载互不依赖，并行执行
    // 本地音乐：文件存在性校验较耗时（尤其曲库大时），加载完成后通过 stateMapper 通知界面刷新
    LocalMusicSheet.setup()
        .then(() => {
            trace("本地音乐初始化完成");
            logger.mark("本地音乐初始化完成");
        })
        .catch(e => {
            errorLog("本地音乐初始化失败", e?.message ?? e);
        });

    // 插件加载会逐个 eval 插件代码，是启动期最重的一步
    PluginManager.setup()
        .then(() => {
            trace("插件初始化完成");
            logger.mark("插件初始化完成");
        })
        .catch(e => {
            errorLog("插件初始化失败", e?.message ?? e);
        })
        .then(() => {
            // 通知等待插件的逻辑（如语音助手拉起播放）
            resolvePluginsReady();
        })
        // 播放器依赖插件获取播放源，放在插件之后
        .then(() => initTrackPlayer(logger))
        .catch(err => {
            errorLog("播放器初始化失败", err?.message ?? err);
            getDefaultStore().set(bootstrapAtom, {
                state: "TrackPlayerError",
                reason: err,
            });
        })
        // 这里依赖 config 里的自动播放开关，需要播放器就绪后执行
        .then(() => {
            if (Config.getConfig("basic.autoPlayWhenAppStart")) {
                TrackPlayer.play();
            }
        });

    ErrorUtils.setGlobalHandler(error => {
        errorLog("未捕获的错误", error);
    });
}

/** 初始化 */
async function setupFolder() {
    await Promise.all([
        checkAndCreateDir(pathConst.dataPath),
        checkAndCreateDir(pathConst.logPath),
        checkAndCreateDir(pathConst.cachePath),
        checkAndCreateDir(pathConst.pluginPath),
        checkAndCreateDir(pathConst.lrcCachePath),
        checkAndCreateDir(pathConst.downloadCachePath),
        checkAndCreateDir(pathConst.localLrcPath),
        checkAndCreateDir(pathConst.downloadPath).then(() => {
            checkAndCreateDir(pathConst.downloadMusicPath);
        }),
    ]);
}

export async function initTrackPlayer(logger?: IPerfLogger) {
    try {
        await doInitTrackPlayer(logger);
    } finally {
        // 无论成功失败都解除“等待播放器就绪”，避免用户点播时永久卡住
        TrackPlayer.markPlaybackReady();
    }
}

async function doInitTrackPlayer(logger?: IPerfLogger) {
    try {
        await RNTrackPlayer.setupPlayer({
            maxCacheSize:
                Config.getConfig("basic.maxCacheSize") ?? 1024 * 1024 * 512,
        });
    } catch (e: any) {
        if (
            e?.message !==
            "The player has already been initialized via setupPlayer."
        ) {
            throw e;
        }
    }
    logger?.mark("加载播放器");

    const capabilities = Config.getConfig("basic.showExitOnNotification")
        ? [
            Capability.Play,
            Capability.Pause,
            Capability.SkipToNext,
            Capability.SkipToPrevious,
            Capability.Stop,
        ]
        : [
            Capability.Play,
            Capability.Pause,
            Capability.SkipToNext,
            Capability.SkipToPrevious,
        ];
    await RNTrackPlayer.updateOptions({
        icon: ImgAsset.logoTransparent,
        progressUpdateEventInterval: 1,
        android: {
            alwaysPauseOnInterruption: true,
            appKilledPlaybackBehavior:
                AppKilledPlaybackBehavior.ContinuePlayback,
        },
        capabilities: capabilities,
        compactCapabilities: capabilities,
        notificationCapabilities: [...capabilities, Capability.SeekTo],
    });
    logger?.mark("播放器初始化完成");
    trace("播放器初始化完成");

    await TrackPlayer.setupTrackPlayer();
    trace("播放列表初始化完成");
    logger?.mark("播放列表初始化完成");

    await lyricManager.setup();

    logger?.mark("歌词初始化完成");
}


/** 不需要阻塞的 */
async function extraMakeup() {
    // 自动更新：延后执行，避免启动后立即下载插件抢占网络与主线程
    delay(15_000, false)
        .then(async () => {
            try {
                if (Config.getConfig("basic.autoUpdatePlugin")) {
                    const lastUpdated =
                        PersistStatus.get("app.pluginUpdateTime") || 0;
                    const now = Date.now();
                    if (Math.abs(now - lastUpdated) > 86400000) {
                        PersistStatus.set("app.pluginUpdateTime", now);
                        const plugins = PluginManager.getEnabledPlugins();
                        for (let i = 0; i < plugins.length; ++i) {
                            const srcUrl = plugins[i].instance.srcUrl;
                            if (srcUrl) {
                                // 静默失败
                                await PluginManager.installPluginFromUrl(
                                    srcUrl,
                                ).catch(emptyFunction);
                            }
                        }
                    }
                }
            } catch { }
        })
        .catch(emptyFunction);

    async function handleLinkingUrl(url: string) {
        // 插件
        try {
            if (url.startsWith("musicfree://install/")) {
                const plugins = url
                    .slice(20)
                    .split(",")
                    .map(decodeURIComponent);
                await Promise.all(
                    plugins.map(it =>
                        PluginManager.installPluginFromUrl(it).catch(emptyFunction),
                    ),
                );
                Toast.success("安装成功~");
            } else if (url.startsWith("musicfree://play")) {
                // 按关键词搜索并播放（车机/第三方App调用）
                // 格式: musicfree://play?keyword=<URL编码的关键词>
                const keyword = decodeURIComponent(
                    url.replace(/^musicfree:\/\/play\?keyword=/, ""),
                );
                if (keyword) {
                    Toast.success(`正在搜索：${keyword}`);
                    // 等插件加载完成（后台加载，最多等 20 秒）
                    await Promise.race([
                        pluginsReady,
                        new Promise<void>(resolve => setTimeout(resolve, 20_000)),
                    ]);
                    const plugins = PluginManager.getSortedSearchablePlugins(
                        "music",
                    );
                    for (const plugin of plugins) {
                        const result = await plugin.methods
                            .search(keyword, 1, "music")
                            .catch(() => null);
                        const musicItem = result?.data?.[0];
                        if (musicItem) {
                            await TrackPlayer.play(
                                musicItem as IMusic.IMusicItem,
                            );
                            Toast.success(`播放：${musicItem.title}`);
                            return;
                        }
                    }
                    Toast.warn("未找到相关歌曲");
                }
            } else if (url.endsWith(".js")) {
                PluginManager.installPluginFromLocalFile(url, {
                    notCheckVersion: Config.getConfig(
                        "basic.notCheckPluginVersion",
                    ),
                })
                    .then(res => {
                        if (res.success) {
                            Toast.success(`插件「${res.pluginName}」安装成功~`);
                        } else {
                            Toast.warn("安装失败: " + res.message);
                        }
                    })
                    .catch(e => {
                        console.log(e);
                        Toast.warn(e?.message ?? "无法识别此插件");
                    });
            } else if (supportLocalMediaType.some(it => url.endsWith(it))) {
                // 本地播放
                const musicItem = await PluginManager.getByHash(
                    localPluginHash,
                )?.instance?.importMusicItem?.(url);
                console.log(musicItem);
                if (musicItem) {
                    TrackPlayer.play(musicItem);
                }
            }
        } catch { }
    }

    // 开启监听
    Linking.addEventListener("url", data => {
        if (data.url) {
            handleLinkingUrl(data.url);
        }
    });
    const initUrl = await Linking.getInitialURL();
    if (initUrl) {
        handleLinkingUrl(initUrl);
    }
}


function bindEvents() {
    // 下载事件
    downloader.on(DownloaderEvent.DownloadError, (reason) => {
        if (reason === DownloadFailReason.NetworkOffline) {
            Toast.warn("当前无网络连接，请等待网络恢复后重试");
        } else if (reason === DownloadFailReason.NotAllowToDownloadInCellular) {
            if (getCurrentDialog()?.name !== "SimpleDialog") {
                showDialog("SimpleDialog", {
                    title: "流量提醒",
                    content: "当前非WIFI环境，为节省流量，请到侧边栏设置中打开【使用移动网络下载】功能后方可继续下载",
                });
            }
        }
    });

    downloader.on(DownloaderEvent.DownloadQueueCompleted, () => {
        Toast.success("下载任务已完成");
    });
}

export default async function () {
    try {
        getDefaultStore().set(bootstrapAtom, {
            "state": "Loading",
        });
        await bootstrapImpl();
        bindEvents();
        getDefaultStore().set(bootstrapAtom, {
            "state": "Done",
        });
    } catch (e: any) {
        errorLog("初始化出错", e);
        if (getDefaultStore().get(bootstrapAtom).state === "Loading") {
            getDefaultStore().set(bootstrapAtom, {
                state: "Fatal",
                reason: e,
            });
        }
    }
    // 开屏动画已在首屏就绪时（bootstrapImpl 内）隐藏，这里兜底处理初始化失败的情况
    console.log("HIDE");
    await SplashScreen.hideAsync().catch(emptyFunction);
}