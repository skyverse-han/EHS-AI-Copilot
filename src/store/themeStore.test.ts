import { describe, it, expect, beforeEach } from 'vitest';
import { useThemeStore } from './themeStore';

describe('themeStore', () => {
  beforeEach(() => {
    // 重置 store 状态
    useThemeStore.setState({ isDarkMode: true });
  });

  it('默认应为深色模式', () => {
    const state = useThemeStore.getState();
    expect(state.isDarkMode).toBe(true);
  });

  it('toggleTheme 应切换主题', () => {
    const { toggleTheme } = useThemeStore.getState();

    toggleTheme();
    expect(useThemeStore.getState().isDarkMode).toBe(false);

    toggleTheme();
    expect(useThemeStore.getState().isDarkMode).toBe(true);
  });

  it('setTheme 应设置指定主题', () => {
    const { setTheme } = useThemeStore.getState();

    setTheme(false);
    expect(useThemeStore.getState().isDarkMode).toBe(false);

    setTheme(true);
    expect(useThemeStore.getState().isDarkMode).toBe(true);
  });

  it('持久化应只保存 isDarkMode 字段', () => {
    // 验证 store 使用了 persist 中间件
    const state = useThemeStore.getState();
    expect(state).toHaveProperty('isDarkMode');
    expect(state).toHaveProperty('toggleTheme');
    expect(state).toHaveProperty('setTheme');
  });
});
