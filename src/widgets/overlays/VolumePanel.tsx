/**
 * 播放器内音量面板：0–100 滑杆（步进 1），拖动实时生效、松手落盘
 *
 * 只管播放器自己的输出增益，不动系统音量——车机上系统音量有实体键，这一层是「这一路声音小一点」
 * 与倍速同一取向：值属于播放态，存在播放会话里，下次启动恢复
 */
import { useRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { definePanel } from '@/components/overlay';
import { IconButton } from '@/components/ui/IconButton';
import { Slider } from '@/components/ui/Slider';
import { Text } from '@/components/ui/Text';
import { player, useVolume } from '@/core/player';
import { layout, opacity, radius, space, useColors } from '@/design';
import { useT } from '@/i18n';

const MAX_VOLUME = 100;
const MIN_VOLUME = 0;
const STEP = 1;

/** 归一到 0–100 的整数，避免滑杆吸附与增减累加带出小数 */
function normalize(value: number): number {
    if (!Number.isFinite(value)) {
        return MAX_VOLUME;
    }
    return Math.min(MAX_VOLUME, Math.max(MIN_VOLUME, Math.round(value)));
}

function VolumePanelView() {
    const t = useT();
    const colors = useColors();
    const current = useVolume();
    const [volume, setVolume] = useState(current);
    // 静音前那次可听音量：静音键再按一次回到这里，而不是硬回 100
    const lastAudible = useRef(current > MIN_VOLUME ? current : MAX_VOLUME);

    const label =
        volume === MIN_VOLUME
            ? t('volumePanel.muted')
            : t('volumePanel.value', { value: String(volume) });

    // 拖动：实时下发到引擎，不落盘；松手时 commit 才写会话
    const preview = (value: number) => {
        const next = normalize(value);
        setVolume(next);
        player.previewVolume(next);
    };

    const commit = (value: number) => {
        const next = normalize(value);
        setVolume(next);
        if (next > MIN_VOLUME) {
            lastAudible.current = next;
        }
        player.setVolume(next).catch(() => undefined);
    };

    const toggleMute = () => {
        commit(volume === MIN_VOLUME ? lastAudible.current : MIN_VOLUME);
    };

    return (
        <View style={styles.root}>
            <Text size="xl" weight="bold" lineHeight="tight">
                {t('volumePanel.title')}
            </Text>
            <Text
                size="lg"
                weight="medium"
                color={volume === MIN_VOLUME ? 'textSecondary' : 'primary'}
                style={styles.value}
            >
                {label}
            </Text>
            <View style={styles.row}>
                <IconButton
                    icon={volume === MIN_VOLUME ? 'volume-x' : 'volume-2'}
                    tone={volume === MIN_VOLUME ? 'textSecondary' : 'primary'}
                    checked={volume === MIN_VOLUME}
                    accessibilityLabel={
                        volume === MIN_VOLUME
                            ? t('volumePanel.a11y.unmute')
                            : t('volumePanel.a11y.mute')
                    }
                    onPress={toggleMute}
                />
                <Slider
                    style={styles.slider}
                    value={volume}
                    min={MIN_VOLUME}
                    max={MAX_VOLUME}
                    step={STEP}
                    onChange={preview}
                    onChangeEnd={commit}
                    // 取消拖动（父手势抢占）时回到已落盘的值，别把预览留在引擎上
                    onChangeCancel={() => {
                        const restored = player.getVolume();
                        setVolume(restored);
                        player.previewVolume(restored);
                    }}
                    accessibilityLabel={t('volumePanel.a11y.slider')}
                    accessibilityValueText={label}
                />
            </View>
            <Pressable
                onPress={() => commit(MAX_VOLUME)}
                disabled={volume === MAX_VOLUME}
                accessibilityRole="button"
                accessibilityState={{ disabled: volume === MAX_VOLUME }}
                accessibilityLabel={t('volumePanel.a11y.reset')}
                style={({ pressed }) => [
                    styles.reset,
                    { backgroundColor: colors.surfaceVariant },
                    pressed && { opacity: opacity.pressed },
                ]}
            >
                <Text weight="medium">{t('volumePanel.reset')}</Text>
            </Pressable>
        </View>
    );
}

/** 打开播放器内音量面板（拖动实时生效、松手持久化） */
export const showVolumePanel = definePanel<void, void>(VolumePanelView);

const styles = StyleSheet.create({
    root: {
        paddingHorizontal: space.lg,
        gap: space.md,
    },
    value: {
        textAlign: 'center',
    },
    row: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: space.md,
    },
    slider: {
        flex: 1,
    },
    reset: {
        minHeight: layout.hitTarget,
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: radius.md,
    },
});