// 视口宽订阅：布局引擎的唯一宽度输入（窗口尺寸变化时重算三面仲裁）
// 真源：跨面协议 §三 断点表（宽度驱动的默认策略）。

import { useEffect, useState } from 'react';

/** 读取当前视口宽；SSR/无 window 时回落到宽屏默认值，避免首帧按窄屏渲染 */
export function readViewportWidth(): number {
  if (typeof window === 'undefined' || typeof window.innerWidth !== 'number') return 1440;
  return window.innerWidth > 0 ? window.innerWidth : 1440;
}

/** 订阅 resize：返回最新视口宽（px） */
export function useViewportWidth(): number {
  const [width, setWidth] = useState<number>(readViewportWidth);

  useEffect(() => {
    const onResize = (): void => setWidth(readViewportWidth());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  return width;
}
