/**
 * @format
 */

import {perfMark} from '@/utils/perfLogger';
import {AppRegistry} from 'react-native';
import {name as appName} from './app.json';
import TrackPlayer from 'react-native-track-player';
import Pages from '@/entry';

// 打点：到这一步说明整棵 JS 模块（含所有页面/组件）已经加载并 eval 完毕
perfMark('JS 模块加载完成');

AppRegistry.registerComponent(appName, () => Pages);
TrackPlayer.registerPlaybackService(() => require('./src/service/index'));
