/**
 * 浮标的纵向落位：默认贴列表下缘（bottom = space.lg），
 * 列表下缘直接落在屏幕底边时（横屏分屏歌单栏——下面没有 MusicBar 承接底部安全区）
 * 必须按 bottomInset 上抬，否则整颗浮标落进系统底栏（车机 dock / 三键导航栏）里看不见
 */
import { StyleSheet } from 'react-native';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

import { LocateCurrentButton } from './LocateCurrentButton';

jest.mock('react-native-reanimated', () => {
    const { View } = jest.requireActual('react-native');
    return {
        __esModule: true,
        default: { View },
        useSharedValue: (value: number) => ({ value }),
        useAnimatedStyle: (factory: () => object) => factory(),
        useReducedMotion: () => false,
        withTiming: (value: number) => value,
    };
});
jest.mock('@/components/ui/Icon', () => ({ Icon: 'Icon' }));
jest.mock('@/i18n', () => ({ useT: () => (key: string) => key }));
jest.mock('@/design', () => ({
    duration: { base: 250 },
    easing: { standard: 'linear' },
    elevation: { md: {} },
    iconSize: { md: 20 },
    layout: { hitTarget: 44 },
    radius: { full: 999 },
    space: { sm: 8, lg: 16 },
    useColors: () => ({ surface: '#fff', border: '#ccc', shadow: '#000' }),
    zIndex: { sticky: 1 },
}));

function render(bottomInset?: number): ReactTestRenderer {
    let renderer!: ReactTestRenderer;
    act(() => {
        renderer = create(
            <LocateCurrentButton
                visible
                onPress={() => {}}
                bottomInset={bottomInset}
            />,
        );
    });
    return renderer;
}

/** 定位层：满幅铺开、贴住列表下缘的那个绝对定位节点 */
function rootStyleOf(renderer: ReactTestRenderer) {
    const [node] = renderer.root.findAll(
        candidate =>
            StyleSheet.flatten(candidate.props.style as never)?.position ===
            'absolute',
    );
    if (node === undefined) {
        throw new Error('找不到浮标的定位层');
    }
    return StyleSheet.flatten(node.props.style as never);
}

describe('浮标纵向落位', () => {
    it('默认贴列表下缘，不自己猜安全区', () => {
        expect(rootStyleOf(render()).bottom).toBe(16);
    });

    it('列表下缘落在屏幕底边时按 bottomInset 上抬', () => {
        expect(rootStyleOf(render(0)).bottom).toBe(16);
        expect(rootStyleOf(render(34)).bottom).toBe(50);
    });
});
